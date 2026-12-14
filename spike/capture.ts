// Recording: live camera, mic arming and the video-only canvas recorder. A finished
// recording becomes a Take. The iOS app records the mic natively (NativeAudioPlugin.swift);
// the web captures the processed voice as PCM.

import { Capacitor } from '@capacitor/core'
import { dbToGain, meterFill, rms } from '../src/audio/db'
import { createVoiceCompressor, withoutMakeupGain } from '../src/audio/dynamics'
import { decodeOptional } from '../src/audio/mix'
import { createPcmCapture, type PcmCapture } from '../src/audio/pcmCapture'
import { processedPerfMs, recorderOffsetSec, type Take } from '../src/audio/take'
import { keepPlaying } from '../src/keepPlaying'
import { micOffsetSec } from '../src/native/compose'
import { NativeAudio, type AudioRoute } from '../src/native/nativeAudio'
import { sessionProblems } from '../src/native/sessionGate'
import { camera, canvas, framesDrawn, media } from './compositor'
import { $, log, showError } from './screen'

const VIDEO_MIMES = [
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
]

const fileInput = $<HTMLInputElement>('file')
const native = Capacitor.isNativePlatform()

let audioCtx: AudioContext | undefined
/** One context for decoding, the web voice chain and the edit preview. */
export const audioContext = () => (audioCtx ??= new AudioContext())

let startedAt = 0
export const getStartedAt = () => startedAt

// --- sheet settings, applied live where the web chain exists ---

let micGainDb = 0
let presenceDb = 0
export function setMicGain(db: number) {
  micGainDb = db
  if (web) web.micGain.gain.value = dbToGain(db)
}
export function setPresence(db: number) {
  presenceDb = db
  if (web) web.presence.gain.value = db
}

// --- camera ---

let cameraStream: Promise<MediaStream> | undefined

export async function openCamera(): Promise<void> {
  // Camera only: asking for audio here would open the mic early (and on iOS, turn voice processing on).
  const pending = (cameraStream ??= navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }))
  let stream: MediaStream
  try {
    stream = await pending
  } catch (e) {
    if (cameraStream === pending) cameraStream = undefined
    throw e
  }
  if (cameraStream !== pending) return // released while opening
  // A track the system ended (app in background) cannot be resumed.
  if (stream.getVideoTracks()[0]?.readyState === 'ended') {
    releaseCamera()
    return openCamera()
  }
  if (camera.srcObject !== stream) {
    camera.srcObject = stream
    watchCamera(stream)
  }
  await camera.play()
}

// Diagnostics for a frozen bubble: says whether the track or the <video> stopped.
function watchCamera(stream: MediaStream) {
  const track = stream.getVideoTracks()[0]
  for (const type of ['mute', 'unmute', 'ended'] as const) track?.addEventListener(type, () => log(`camera track: ${type}`))
}
camera.addEventListener('pause', () => log('camera video: pause'))
keepPlaying(camera, (e) => log(`camera resume: ${(e as Error).name}: ${(e as Error).message}`))

function logCameraHealth(when: string) {
  const track = (camera.srcObject as MediaStream | null)?.getVideoTracks()[0]
  log(
    `camera (${when}): paused ${camera.paused}, time ${camera.currentTime.toFixed(2)}, ` +
      `frames ${camera.getVideoPlaybackQuality?.().totalVideoFrames ?? '?'}, drawn ${framesDrawn}, source ${media.currentTime.toFixed(2)}, ` +
      `track ${track ? `${track.readyState}${track.muted ? ' muted' : ''}` : 'none'}`,
  )
}

export function releaseCamera(): void {
  const pending = cameraStream
  cameraStream = undefined
  camera.srcObject = null
  pending?.then(
    (stream) => stream.getTracks().forEach((t) => t.stop()),
    () => {},
  )
}

// --- arming the mic ---

let web: { mic: MediaStream; presence: BiquadFilterNode; micGain: GainNode; analyser: AnalyserNode; pcm: PcmCapture } | undefined
let mediaSource: MediaElementAudioSourceNode | undefined
let micStartedAtMs = 0
let armed: Promise<void> | undefined

/** Call synchronously in the Record tap: resolves once the mic can record. */
export function armRecording(): Promise<void> {
  const ctx = audioContext()
  void ctx.resume()
  interruption = undefined
  lastGate = ''
  if (native) return (armed = armNative())
  // Unlock the source video in the tap: play() after the countdown has no user activation.
  media.play().catch(() => {})
  media.pause()
  media.currentTime = 0
  // Browser defaults (echo cancellation, noise suppression, auto gain all on) — best on iPhone.
  return (armed = armWeb(ctx, navigator.mediaDevices.getUserMedia({ audio: true })))
}

async function armWeb(ctx: AudioContext, request: Promise<MediaStream>): Promise<void> {
  const mic = await request
  try {
    await openCamera()
    log(`mic: ${JSON.stringify(mic.getAudioTracks()[0]?.getSettings())}`)
    // Routed through Web Audio as before: the speaker plays the video at full volume.
    mediaSource ??= ctx.createMediaElementSource(media)
    mediaSource.disconnect()
    mediaSource.connect(ctx.destination)

    // Mic, never to the speaker: low cut (rumble/handling) -> presence -> compressor -> gain.
    const lowCut = ctx.createBiquadFilter()
    lowCut.type = 'highpass'
    lowCut.frequency.value = 90
    const presence = ctx.createBiquadFilter()
    presence.type = 'peaking'
    presence.frequency.value = 4500
    presence.Q.value = 0.8
    presence.gain.value = presenceDb
    const micGain = ctx.createGain()
    micGain.gain.value = dbToGain(micGainDb)
    const analyser = ctx.createAnalyser()
    const voiceComp = createVoiceCompressor(ctx)
    ctx.createMediaStreamSource(mic).connect(lowCut).connect(presence).connect(voiceComp)
    withoutMakeupGain(ctx, voiceComp).connect(micGain).connect(analyser)
    web = { mic, presence, micGain, analyser, pcm: await createPcmCapture(ctx, micGain) }
  } catch (e) {
    mic.getTracks().forEach((t) => t.stop())
    throw e
  }
}

async function armNative(): Promise<void> {
  await openCamera()
  await checkGate('camera open')
  micStartedAtMs = (await NativeAudio.startMic()).startedAtMs
  // Again, now that the session has settled: a resume during the switch may have been refused.
  if (camera.paused) await camera.play().catch((e: unknown) => log(`camera resume: ${String(e)}`))
  logCameraHealth('mic started')
}

function releaseWebMic() {
  web?.pcm.dispose()
  web?.mic.getTracks().forEach((t) => t.stop())
  web = undefined
}

/** Countdown cancelled, or the start failed: lets go of the mic. */
export async function disarmRecording(): Promise<void> {
  await armed?.catch(() => {})
  armed = undefined
  stopVideoRecorder()
  recording = undefined
  if (native) await NativeAudio.stopMic().catch(() => undefined) // the file is ignored
  else releaseWebMic()
}

// --- recording ---

let recording:
  | {
      recorder: MediaRecorder
      chunks: Blob[]
      stopped: Promise<void>
      startPerfMs: number
      stopPerfMs: number
      startedAtMs: number
      sourceStartSec: number
      gateTimer?: ReturnType<typeof setInterval>
      healthTimer?: ReturnType<typeof setInterval>
    }
  | undefined
let meterFrame = 0
let voiceLevel: (fill: number) => void = () => {}

export const isRecording = () => recording?.recorder.state === 'recording'
export function onVoiceLevel(fn: (fill: number) => void): void {
  voiceLevel = fn
}

function meterLoop(analyser: AnalyserNode) {
  const samples = new Float32Array(analyser.fftSize)
  const tick = () => {
    analyser.getFloatTimeDomainData(samples)
    voiceLevel(meterFill(rms(samples)))
    meterFrame = requestAnimationFrame(tick)
  }
  tick()
}

/** At countdown 0: source from 0:00 and both recorders together. */
export async function beginRecording(onSourceEnded: () => void): Promise<void> {
  logCameraHealth('before record')
  media.currentTime = 0
  await media.play()
  if (native) await checkGate('video playing')
  const mime = VIDEO_MIMES.find((m) => MediaRecorder.isTypeSupported(m))
  log(`mime: ${mime ?? '(browser default)'}`)
  const recorder = new MediaRecorder(canvas.captureStream(30), mime ? { mimeType: mime } : {})
  let onStop: () => void
  const take: NonNullable<typeof recording> = {
    recorder,
    chunks: [],
    stopped: new Promise<void>((resolve) => (onStop = resolve)),
    startPerfMs: performance.now(),
    stopPerfMs: 0,
    startedAtMs: Date.now(),
    sourceStartSec: media.currentTime,
  }
  recorder.onstart = () => {
    take.startPerfMs = performance.now()
    take.startedAtMs = Date.now()
    take.sourceStartSec = media.currentTime
  }
  recorder.ondataavailable = (e) => {
    if (e.data.size) take.chunks.push(e.data)
  }
  recorder.onstop = () => {
    take.stopPerfMs = performance.now()
    onStop()
  }
  recorder.start(1000)
  web?.pcm.start()
  recording = take
  startedAt = performance.now()
  take.healthTimer = setInterval(() => logCameraHealth('recording'), 1000)
  media.onended = onSourceEnded
  if (native) {
    take.gateTimer = setInterval(() => void checkGate('recording').catch((e: unknown) => showError(e, 'gate check')), 2000)
  } else if (web) {
    meterLoop(web.analyser)
  }
}

function stopVideoRecorder() {
  clearInterval(recording?.gateTimer)
  clearInterval(recording?.healthTimer)
  cancelAnimationFrame(meterFrame)
  voiceLevel(0)
  media.onended = null
  media.pause()
  if (recording?.recorder.state === 'recording') recording.recorder.stop()
  startedAt = 0
}

const sources = new WeakMap<File, Promise<AudioBuffer | undefined>>()

async function sourceAudio(): Promise<AudioBuffer | undefined> {
  const file = fileInput.files?.[0]
  if (!file) return undefined
  let decoding = sources.get(file)
  if (!decoding) {
    decoding = decodeOptional(audioContext(), file)
    sources.set(file, decoding)
  }
  const buffer = await decoding
  if (!buffer) log('source: no decodable audio')
  return buffer
}

export async function finishRecording(): Promise<Take> {
  const current = recording
  if (!current) throw new Error('not recording')
  const ctx = audioContext()
  stopVideoRecorder()
  try {
    await current.stopped
    const durationSec = (current.stopPerfMs - current.startPerfMs) / 1000
    const video = new Blob(current.chunks, { type: current.recorder.mimeType || 'video/mp4' })
    let voice: AudioBuffer
    let voiceOffsetSec: number
    let voicePreGainDb = 0
    if (native) {
      if (interruption) throw interrupted()
      const mic = await NativeAudio.stopMic()
      const data = await (await fetch(Capacitor.convertFileSrc(mic.path))).arrayBuffer()
      const decodeStart = performance.now()
      voice = await ctx.decodeAudioData(data)
      log(`mic: ${mic.durationMs.toFixed(0)} ms, decoded in ${(performance.now() - decodeStart).toFixed(0)} ms`)
      voiceOffsetSec = micOffsetSec(micStartedAtMs, current.startedAtMs)
      voicePreGainDb = micGainDb
    } else {
      if (!web) throw new Error('the mic is not open')
      voice = await web.pcm.stop()
      const voiceStartedPerfMs = processedPerfMs(await web.pcm.started, ctx.currentTime, performance.now())
      voiceOffsetSec = recorderOffsetSec(current.startPerfMs, voiceStartedPerfMs)
    }
    const sourceStart = performance.now()
    const source = await sourceAudio()
    log(
      `take: ${durationSec.toFixed(2)} s, voiceOffsetSec ${voiceOffsetSec.toFixed(3)}, ` +
        `sourceStartSec ${current.sourceStartSec.toFixed(3)}, source decoded in ${(performance.now() - sourceStart).toFixed(0)} ms, ` +
        `video ${video.type} ${(video.size / 1e6).toFixed(2)} MB`,
    )
    return { video, voice, source, voiceOffsetSec, sourceStartSec: current.sourceStartSec, durationSec, voicePreGainDb }
  } finally {
    recording = undefined
    armed = undefined
    releaseWebMic()
  }
}

// --- iOS app: native mic (NativeAudioPlugin.swift) ---

let nativeRoute: AudioRoute | undefined
export const getNativeRoute = () => nativeRoute
// Set when iOS interrupts the take; the plugin has already discarded the mic file.
let interruption: string | undefined
let onInterrupted: () => void = () => {}
export const interrupted = () => new Error(`iOS interrupted the mic, the voice was discarded: ${interruption}`)
export function onInterruption(fn: () => void): void {
  onInterrupted = fn
}

if (native) {
  void NativeAudio.addListener('sessionChange', ({ reason, session }) => {
    log(`sessionChange (${reason}): ${JSON.stringify(session)}`)
    if (reason === 'newDeviceAvailable' || reason === 'oldDeviceUnavailable') onDevicesChanged()
  })
  void NativeAudio.addListener('interruption', ({ reason, wasRecording }) => {
    log(`interruption (${reason}), take discarded: ${wasRecording}`)
    if (!wasRecording) return
    interruption = reason
    onInterrupted()
  })
  void NativeAudio.addListener('level', ({ rms: level }) => {
    if (isRecording()) voiceLevel(meterFill(level))
  })
}

// Configured as soon as there is something to record, so the route hint shows before Record.
export async function prepareNative(): Promise<{ route: AudioRoute; headsetMic: boolean }> {
  const { route, headsetMic, session } = await NativeAudio.prepare()
  nativeRoute = route
  if (!headsetMic) usingHeadsetMic = false
  log(`native route: ${route}, headset mic: ${headsetMic}\nsession: ${JSON.stringify(session)}`)
  return { route, headsetMic }
}

let usingHeadsetMic = false
export async function setHeadsetMic(headset: boolean): Promise<void> {
  const session = await NativeAudio.setMic({ headset })
  usingHeadsetMic = headset
  log(`headset mic ${headset}: ${JSON.stringify(session)}`)
}

/** Headphones plugged in or removed. */
export function onDeviceChange(fn: () => void): void {
  onDevicesChanged = fn
}
let onDevicesChanged: () => void = () => {}

// Logs the gate verdict only when it changes, so polling does not flood the log.
let lastGate = ''
async function checkGate(when: string) {
  if (!nativeRoute) return
  const problems = sessionProblems(nativeRoute, await NativeAudio.diagnostics(), usingHeadsetMic)
  const verdict = problems.length ? `FAIL: ${problems.join('; ')}` : 'ok'
  if (verdict !== lastGate) log(`gate (${when}): ${verdict}`)
  lastGate = verdict
}
