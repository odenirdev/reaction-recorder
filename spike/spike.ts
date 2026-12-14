// Throwaway iOS spike: canvas capture + Web Audio mix + MediaRecorder output.
// Deleted in Task 9.

const MIMES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const fileInput = $<HTMLInputElement>('file')
const startBtn = $<HTMLButtonElement>('start')
const stopBtn = $<HTMLButtonElement>('stop')
const micVolInput = $<HTMLInputElement>('micVol')
const mediaVolInput = $<HTMLInputElement>('mediaVol')
const canvas = $<HTMLCanvasElement>('canvas')
const logEl = $<HTMLPreElement>('log')
const resultEl = $<HTMLDivElement>('resultMedia')
const downloadLink = $<HTMLAnchorElement>('download')
const timerEl = $<HTMLSpanElement>('timer')
const sheet = $<HTMLElement>('sheet')
const g = canvas.getContext('2d')!

// Which screen is visible; CSS in index.html hides controls per state.
type ScreenState = 'empty' | 'ready' | 'recording' | 'result'
const setState = (state: ScreenState) => {
  document.body.dataset.state = state
}

$<HTMLButtonElement>('openSheet').addEventListener('click', () => (sheet.hidden = false))
$<HTMLButtonElement>('closeSheet').addEventListener('click', () => (sheet.hidden = true))
$<HTMLButtonElement>('again').addEventListener('click', () => setState('ready'))

const log = (msg: string) => {
  logEl.textContent += msg + '\n'
}

const media = document.createElement('video')
media.playsInline = true
media.preload = 'auto'
const camera = document.createElement('video')
camera.playsInline = true
camera.muted = true

let audioCtx: AudioContext | undefined
let mediaSource: MediaElementAudioSourceNode | undefined
let micVol: GainNode | undefined
let mediaVol: GainNode | undefined
let presence: BiquadFilterNode | undefined
let recorder: MediaRecorder | undefined
let raf = 0
let startedAt = 0

// Two levels for the recording mix only; the speaker always plays the video at full volume.
function bindVolume(input: HTMLInputElement, labelId: string, digits: number, get: () => GainNode | undefined) {
  const label = $<HTMLSpanElement>(labelId)
  input.addEventListener('input', () => {
    const v = Number(input.value)
    label.textContent = v.toFixed(digits)
    const node = get()
    if (node) node.gain.value = v
  })
}
bindVolume(micVolInput, 'micVolVal', 1, () => micVol)
bindVolume(mediaVolInput, 'mediaVolVal', 2, () => mediaVol)

// Presence boost on the voice to offset the highs iOS voice processing cuts.
const presenceInput = $<HTMLInputElement>('presence')
presenceInput.addEventListener('input', () => {
  $<HTMLSpanElement>('presenceVal').textContent = `${presenceInput.value} dB`
  if (presence) presence.gain.value = Number(presenceInput.value)
})

// Voice dynamics: evens out loud and quiet moments before the mic gain.
// Web Audio defaults: threshold -24 dB, knee 30, ratio 12, attack 3 ms, release 250 ms.
function createVoiceCompressor(ctx: AudioContext): DynamicsCompressorNode {
  const comp = ctx.createDynamicsCompressor()
  // TODO(user): tune threshold / knee / ratio / attack / release for reactions.
  return comp
}

// Brick-wall-ish limiter on the final mix: the sum of mic (up to 4x) and video
// must never exceed 0 dBFS, or the AAC encoder clips (the "estouro" on laughs).
function createMixLimiter(ctx: AudioContext): DynamicsCompressorNode {
  const lim = ctx.createDynamicsCompressor()
  lim.threshold.value = -3
  lim.knee.value = 0
  lim.ratio.value = 20
  lim.attack.value = 0.001
  lim.release.value = 0.1
  return lim
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0]
  if (!file) return
  media.src = URL.createObjectURL(file)
  media.addEventListener(
    'loadedmetadata',
    () => {
      const scale = Math.min(1, 1080 / Math.max(media.videoWidth, media.videoHeight))
      canvas.width = Math.floor((media.videoWidth * scale) / 2) * 2
      canvas.height = Math.floor((media.videoHeight * scale) / 2) * 2
      log(`source ${media.videoWidth}x${media.videoHeight} → canvas ${canvas.width}x${canvas.height}`)
      startBtn.disabled = false
      setState('ready')
    },
    { once: true },
  )
  // Keep the compositor running from the first frame so the bubble can be positioned before recording.
  media.addEventListener('loadeddata', () => raf || draw(), { once: true })
})

// Camera bubble: top-left corner, normalized to the canvas size so preview and output match.
const BUBBLE_RATIO = 0.28
const pos = { x: 0.06, y: 0.08 }

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

// `object-fit: cover` in index.html scales the canvas to fill the screen and crops the overflow.
function coverTransform() {
  const r = canvas.getBoundingClientRect()
  const scale = Math.max(r.width / canvas.width, r.height / canvas.height) || 1
  return { r, scale, ox: (r.width - canvas.width * scale) / 2, oy: (r.height - canvas.height * scale) / 2 }
}

function toCanvasPoint(e: PointerEvent) {
  const { r, scale, ox, oy } = coverTransform()
  return { x: (e.clientX - r.left - ox) / scale, y: (e.clientY - r.top - oy) / scale }
}

// Kept inside the on-screen part of the canvas, so the bubble is never cropped in the preview.
function bubbleRect() {
  const { r, scale, ox, oy } = coverTransform()
  const d = Math.round(canvas.width * BUBBLE_RATIO)
  const x0 = Math.max(0, -ox / scale)
  const y0 = Math.max(0, -oy / scale)
  const x1 = Math.min(canvas.width, (r.width - ox) / scale) - d
  const y1 = Math.min(canvas.height, (r.height - oy) / scale) - d
  return {
    x: Math.round(clamp(pos.x * canvas.width, x0, Math.max(x0, x1))),
    y: Math.round(clamp(pos.y * canvas.height, y0, Math.max(y0, y1))),
    d,
  }
}
let grab: { dx: number; dy: number } | null = null

canvas.addEventListener('pointerdown', (e) => {
  const p = toCanvasPoint(e)
  const b = bubbleRect()
  const slop = b.d * 0.15 // fingers are bigger than the ring
  if (p.x < b.x - slop || p.x > b.x + b.d + slop || p.y < b.y - slop || p.y > b.y + b.d + slop) return
  grab = { dx: p.x - b.x, dy: p.y - b.y }
  canvas.setPointerCapture(e.pointerId)
})
canvas.addEventListener('pointermove', (e) => {
  if (!grab) return
  const p = toCanvasPoint(e)
  pos.x = (p.x - grab.dx) / canvas.width
  pos.y = (p.y - grab.dy) / canvas.height
  // Store the clamped value so the bubble does not "stick" past the edge on the way back.
  const b = bubbleRect()
  pos.x = b.x / canvas.width
  pos.y = b.y / canvas.height
})
for (const type of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(type, () => (grab = null))

function draw() {
  const W = canvas.width
  const H = canvas.height
  g.drawImage(media, 0, 0, W, H)
  const { x, y, d } = bubbleRect()
  if (camera.readyState >= 2) {
    const cw = camera.videoWidth
    const ch = camera.videoHeight
    const side = Math.min(cw, ch)
    g.save()
    g.beginPath()
    g.ellipse(x + d / 2, y + d / 2, d / 2, d / 2, 0, 0, Math.PI * 2)
    g.clip()
    g.translate(x + d, y)
    g.scale(-1, 1)
    g.drawImage(camera, (cw - side) / 2, (ch - side) / 2, side, side, 0, 0, d, d)
    g.restore()
  } else {
    // Camera opens on record; show where it will land.
    g.beginPath()
    g.ellipse(x + d / 2, y + d / 2, d / 2, d / 2, 0, 0, Math.PI * 2)
    g.fillStyle = 'rgba(20,18,37,.55)'
    g.fill()
  }
  g.beginPath()
  g.ellipse(x + d / 2, y + d / 2, d / 2, d / 2, 0, 0, Math.PI * 2)
  g.lineWidth = Math.max(2, Math.round(d * 0.03))
  g.strokeStyle = '#fff'
  g.stroke()
  if (startedAt) {
    const secs = Math.floor((performance.now() - startedAt) / 1000)
    timerEl.textContent = `● ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
  }
  raf = requestAnimationFrame(draw)
}

startBtn.addEventListener('click', () => {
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
      mixBus.connect(dest)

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
      ctx
        .createMediaStreamSource(mic)
        .connect(lowCut)
        .connect(presence)
        .connect(createVoiceCompressor(ctx))
        .connect(micVol)
        .connect(mixBus)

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
        const blob = new Blob(chunks, { type })
        const url = URL.createObjectURL(blob)
        const secs = ((performance.now() - startedAt) / 1000).toFixed(1)
        log(`recorder.mimeType: ${type}\nsize: ${(blob.size / 1e6).toFixed(2)} MB\nwall duration: ${secs}s`)
        const out = document.createElement('video')
        out.controls = true
        out.playsInline = true
        out.src = url
        out.addEventListener('loadedmetadata', () => log(`result duration: ${out.duration}s, ${out.videoWidth}x${out.videoHeight}`))
        downloadLink.href = url
        downloadLink.download = `spike.${type.includes('mp4') ? 'mp4' : 'webm'}`
        resultEl.replaceChildren(out)
        startedAt = 0
        startBtn.disabled = false
        stopBtn.disabled = true
        setState('result')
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
    .catch((err: unknown) => {
      log(`error: ${String(err)}`)
      startBtn.disabled = false
      setState('ready')
      // Surface the error: the log lives in the audio sheet.
      $<HTMLDetailsElement>('logBox').open = true
      sheet.hidden = false
    })
})

stopBtn.addEventListener('click', () => {
  if (recorder?.state === 'recording') recorder.stop()
})
