// Recording. Web: canvas + Web Audio mix into one MediaRecorder (startWeb).
// iOS app (Capacitor): the mic is recorded natively instead (startNative).

import { Capacitor } from '@capacitor/core'
import { NativeAudio, type AudioRoute } from '../src/native/nativeAudio'
import { sessionProblems } from '../src/native/sessionGate'
import { micOffsetSec } from '../src/native/compose'
import { clearCache, writeToCache } from '../src/native/cacheFile'
import { createMixLimiter, createVoiceCompressor, withoutMakeupGain } from '../src/audio/dynamics'
import { camera, canvas, media } from './compositor'
import { $, log, setState, showError } from './screen'

const MIMES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

const fileInput = $<HTMLInputElement>('file')
const startBtn = $<HTMLButtonElement>('start')
const stopBtn = $<HTMLButtonElement>('stop')
const micVolInput = $<HTMLInputElement>('micVol')
const mediaVolInput = $<HTMLInputElement>('mediaVol')
const presenceInput = $<HTMLInputElement>('presence')
const timerEl = $<HTMLSpanElement>('timer')

/** A composed file in the app's tmp dir (iOS app). */
export type NativeFile = { path: string; uri: string }
export type OnResult = (take: Blob | NativeFile, extras?: HTMLElement[]) => void

let audioCtx: AudioContext | undefined
let mediaSource: MediaElementAudioSourceNode | undefined
let micVol: GainNode | undefined
let mediaVol: GainNode | undefined
let presence: BiquadFilterNode | undefined
let recorder: MediaRecorder | undefined
let startedAt = 0

const native = Capacitor.isNativePlatform()
let nativeRoute: AudioRoute | undefined
// Set when iOS interrupts the take; the plugin has already discarded the mic file.
let interruption: string | undefined

export const getStartedAt = () => startedAt
export const resetStartedAt = () => {
  startedAt = 0
}
export const getNativeRoute = () => nativeRoute
export const isRecording = () => recorder?.state === 'recording'
export function stopRecording() {
  if (recorder?.state === 'recording') recorder.stop()
}

// Live changes from the audio sheet; no-ops until the web chain exists.
export function setMicVolume(v: number) {
  if (micVol) micVol.gain.value = v
}
export function setMediaVolume(v: number) {
  if (mediaVol) mediaVol.gain.value = v
}
export function setPresence(db: number) {
  if (presence) presence.gain.value = db
}

export function startWeb(showResult: OnResult) {
  // Everything below that needs user activation runs synchronously in the tap.
  audioCtx ??= new AudioContext()
  void audioCtx.resume()
  const ctx = audioCtx
  startBtn.disabled = true
  navigator.mediaDevices
    // Browser defaults (echo cancellation, noise suppression, auto gain all on) — best on iPhone.
    .getUserMedia({
      video: { facingMode: 'user' },
      audio: true,
    })
    .then(async (mic) => {
      camera.srcObject = mic
      log(`mic: ${JSON.stringify(mic.getAudioTracks()[0]?.getSettings())}`)
      await camera.play()
      const dest = ctx.createMediaStreamDestination()
      const mixBus = createMixLimiter(ctx)
      withoutMakeupGain(ctx, mixBus).connect(dest)

      // Video: full volume to the speaker, adjustable volume into the recording.
      mediaSource ??= ctx.createMediaElementSource(media)
      mediaSource.disconnect()
      mediaSource.connect(ctx.destination)
      mediaVol = ctx.createGain()
      mediaVol.gain.value = Number(mediaVolInput.value)
      mediaSource.connect(mediaVol).connect(mixBus)

      // Mic: adjustable volume into the recording only, never to the speaker.
      // Chain: low cut (rumble/handling) -> presence -> compressor -> gain -> limiter.
      const lowCut = ctx.createBiquadFilter()
      lowCut.type = 'highpass'
      lowCut.frequency.value = 90
      presence = ctx.createBiquadFilter()
      presence.type = 'peaking'
      presence.frequency.value = 4500
      presence.Q.value = 0.8
      presence.gain.value = Number(presenceInput.value)
      micVol = ctx.createGain()
      micVol.gain.value = Number(micVolInput.value)
      const voiceComp = createVoiceCompressor(ctx)
      ctx.createMediaStreamSource(mic).connect(lowCut).connect(presence).connect(voiceComp)
      withoutMakeupGain(ctx, voiceComp).connect(micVol).connect(mixBus)

      const mime = MIMES.find((m) => MediaRecorder.isTypeSupported(m))
      log(`mime: ${mime ?? '(browser default)'}`)
      const stream = new MediaStream([
        ...canvas.captureStream(30).getVideoTracks(),
        ...dest.stream.getAudioTracks(),
      ])
      const chunks: Blob[] = []
      // High AAC/Opus bitrate so the encoder doesn't low-pass the voice.
      recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 192_000 })
      log(`audio bitrate: requested 192000, actual ${recorder.audioBitsPerSecond}`)
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data)
      }
      recorder.onstop = () => {
        media.pause()
        mic.getTracks().forEach((t) => t.stop())
        camera.srcObject = null
        const type = recorder?.mimeType || mime || 'video/mp4'
        showResult(new Blob(chunks, { type }))
      }
      media.currentTime = 0
      timerEl.textContent = '● 0:00'
      setState('recording')
      await media.play()
      recorder.start(1000)
      startedAt = performance.now()
      stopBtn.disabled = false
      media.onended = () => recorder?.state === 'recording' && recorder.stop()
    })
    .catch((e: unknown) => showError(e, 'start recording'))
}

// --- iOS app: native mic (NativeAudioPlugin.swift), web records video only ---

if (native) {
  void NativeAudio.addListener('sessionChange', ({ reason, session }) =>
    log(`sessionChange (${reason}): ${JSON.stringify(session)}`),
  )
  void NativeAudio.addListener('interruption', ({ reason, wasRecording }) => {
    log(`interruption (${reason}), take discarded: ${wasRecording}`)
    if (!wasRecording) return
    interruption = reason
    if (recorder?.state === 'recording') recorder.stop()
  })
}

// Configured as soon as there is something to record, so the route hint shows before Start.
export async function prepareNative() {
  const { route, session } = await NativeAudio.prepare()
  nativeRoute = route
  log(`native route: ${route}\nsession: ${JSON.stringify(session)}`)
  if (route === 'speaker') log('hint: use headphones for the best audio')
}

// Logs the gate verdict only when it changes, so polling does not flood the log.
let lastGate = ''
async function checkGate(when: string) {
  if (!nativeRoute) return
  const problems = sessionProblems(nativeRoute, await NativeAudio.diagnostics())
  const verdict = problems.length ? `FAIL: ${problems.join('; ')}` : 'ok'
  if (verdict !== lastGate) log(`gate (${when}): ${verdict}`)
  lastGate = verdict
}

const TAKE_DIR = 'take'

// Writes the web recording and the source file where native code can read them, then muxes.
async function composeTake(video: Blob, micPath: string, offset: number, sourceStartSec: number) {
  await clearCache(TAKE_DIR)
  const videoPath = await writeToCache(video, `${TAKE_DIR}/video.${video.type.includes('webm') ? 'webm' : 'mp4'}`)
  const source = fileInput.files?.[0]
  // AVFoundation picks the container by extension.
  const sourceExt = source?.name.split('.').pop()?.toLowerCase() || 'mov'
  const sourcePath = source ? await writeToCache(source, `${TAKE_DIR}/source.${sourceExt}`) : undefined
  return NativeAudio.compose({
    videoPath,
    micPath,
    micOffsetSec: offset,
    sourcePath,
    sourceStartSec,
    micVolume: Number(micVolInput.value),
    sourceVolume: Number(mediaVolInput.value),
  })
}

export async function startNative(showResult: OnResult) {
  startBtn.disabled = true
  lastGate = ''
  interruption = undefined
  // Camera only: asking WebKit for audio would turn its voice processing on.
  const cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false })
  camera.srcObject = cam
  await camera.play()
  const { startedAtMs: micStartedAtMs } = await checkGate('camera open')
    .then(() => NativeAudio.startMic())
    .catch((err: unknown) => {
      cam.getTracks().forEach((t) => t.stop())
      camera.srcObject = null
      throw err
    })

  const mime = ['video/mp4', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m))
  const chunks: Blob[] = []
  recorder = new MediaRecorder(canvas.captureStream(30), mime ? { mimeType: mime } : {})
  let videoStartedAtMs = 0
  let sourceStartSec = 0
  recorder.onstart = () => {
    videoStartedAtMs = Date.now()
    sourceStartSec = media.currentTime
  }
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data)
  }
  const gateTimer = setInterval(() => void checkGate('recording').catch((e: unknown) => showError(e, 'gate check')), 2000)
  recorder.onstop = () => {
    clearInterval(gateTimer)
    media.pause()
    cam.getTracks().forEach((t) => t.stop())
    camera.srcObject = null
    const video = new Blob(chunks, { type: recorder?.mimeType || mime || 'video/mp4' })
    if (interruption) {
      showResult(video)
      showError(new Error(`iOS interrupted the mic, the voice was discarded: ${interruption}`), 'recording interrupted')
      return
    }
    NativeAudio.stopMic()
      .catch((e: unknown) => {
        // Keep the take's video even if the mic file is lost.
        showResult(video)
        showError(e, 'stop mic')
      })
      .then(async (mic) => {
        if (!mic) return
        const offset = micOffsetSec(micStartedAtMs, videoStartedAtMs)
        log(`mic: ${mic.durationMs.toFixed(0)} ms, offset on video: ${(offset * 1000).toFixed(0)} ms, source from ${sourceStartSec.toFixed(2)} s`)
        // Voice alone, to judge it by ear.
        const voice = document.createElement('audio')
        voice.controls = true
        voice.src = Capacitor.convertFileSrc(mic.path)
        timerEl.textContent = 'Montando vídeo…'
        const composeStart = performance.now()
        try {
          const composed = await composeTake(video, mic.path, offset, sourceStartSec)
          log(`compose: ${((performance.now() - composeStart) / 1000).toFixed(1)} s`)
          showResult(composed, [voice])
        } catch (e) {
          showResult(video, [voice])
          showError(e, 'compose')
        }
      })
  }

  media.currentTime = 0
  timerEl.textContent = '● 0:00'
  setState('recording')
  await media.play()
  await checkGate('video playing')
  recorder.start(1000)
  startedAt = performance.now()
  stopBtn.disabled = false
  media.onended = () => recorder?.state === 'recording' && recorder.stop()
}
