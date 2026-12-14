// Throwaway iOS spike: entry point. Wires the buttons, the file input, the audio sheet
// and the result screen. See capture.ts (recording) and compositor.ts (canvas).

import { Capacitor } from '@capacitor/core'
import { Share } from '@capacitor/share'
import {
  getNativeRoute,
  getStartedAt,
  isRecording,
  prepareNative,
  resetStartedAt,
  setMediaVolume,
  setMicVolume,
  setPresence,
  startNative,
  startWeb,
  stopRecording,
  type NativeFile,
} from './capture'
import { bindTimer, canvas, media, startCompositor } from './compositor'
import { $, configureReport, log, setState, showError, showReport } from './screen'

const fileInput = $<HTMLInputElement>('file')
const startBtn = $<HTMLButtonElement>('start')
const stopBtn = $<HTMLButtonElement>('stop')
const micVolInput = $<HTMLInputElement>('micVol')
const mediaVolInput = $<HTMLInputElement>('mediaVol')
const resultEl = $<HTMLDivElement>('resultMedia')
const downloadLink = $<HTMLAnchorElement>('download')
const sheet = $<HTMLElement>('sheet')
const native = Capacitor.isNativePlatform()

bindTimer(getStartedAt)
configureReport({
  route: getNativeRoute,
  recover: () => {
    if (isRecording()) return
    startBtn.disabled = false
    if (document.body.dataset.state === 'recording') setState('ready')
  },
})

$<HTMLButtonElement>('openSheet').addEventListener('click', () => (sheet.hidden = false))
$<HTMLButtonElement>('closeSheet').addEventListener('click', () => (sheet.hidden = true))
$<HTMLButtonElement>('again').addEventListener('click', () => setState('ready'))
$<HTMLButtonElement>('showLog').addEventListener('click', () => showReport('Log técnico', '', []))

// Two levels for the recording mix only; the speaker always plays the video at full volume.
function bindVolume(input: HTMLInputElement, labelId: string, digits: number, set: (v: number) => void) {
  const label = $<HTMLSpanElement>(labelId)
  input.addEventListener('input', () => {
    const v = Number(input.value)
    label.textContent = v.toFixed(digits)
    set(v)
  })
}
bindVolume(micVolInput, 'micVolVal', 1, setMicVolume)
bindVolume(mediaVolInput, 'mediaVolVal', 2, setMediaVolume)

// Presence boost on the voice to offset the highs iOS voice processing cuts.
const presenceInput = $<HTMLInputElement>('presence')
presenceInput.addEventListener('input', () => {
  $<HTMLSpanElement>('presenceVal').textContent = `${presenceInput.value} dB`
  setPresence(Number(presenceInput.value))
})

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
      if (native) prepareNative().catch((e: unknown) => showError(e, 'prepare audio session'))
    },
    { once: true },
  )
  // Keep the compositor running from the first frame so the bubble can be positioned before recording.
  media.addEventListener('loadeddata', startCompositor, { once: true })
})

startBtn.addEventListener('click', () => {
  if (native) return void startNative(showResult).catch((e: unknown) => showError(e, 'start recording'))
  startWeb(showResult)
})

function showResult(take: Blob | NativeFile, extras: HTMLElement[] = []) {
  const secs = ((performance.now() - getStartedAt()) / 1000).toFixed(1)
  const out = document.createElement('video')
  out.controls = true
  out.playsInline = true
  if (take instanceof Blob) {
    log(`recorder.mimeType: ${take.type}\nsize: ${(take.size / 1e6).toFixed(2)} MB\nwall duration: ${secs}s`)
    out.src = URL.createObjectURL(take)
    downloadLink.href = out.src
    downloadLink.download = `spike.${take.type.includes('mp4') ? 'mp4' : 'webm'}`
    downloadLink.onclick = null
  } else {
    log(`composed: ${take.path}\nwall duration: ${secs}s`)
    out.src = Capacitor.convertFileSrc(take.path)
    // A WebView download cannot reach Photos; the share sheet has "Save Video".
    downloadLink.removeAttribute('href')
    downloadLink.onclick = (e) => {
      e.preventDefault()
      Share.share({ files: [take.uri] }).catch((err: unknown) => showError(err, 'share'))
    }
  }
  out.addEventListener('loadedmetadata', () => log(`result duration: ${out.duration}s, ${out.videoWidth}x${out.videoHeight}`))
  resultEl.replaceChildren(out, ...extras)
  resetStartedAt()
  startBtn.disabled = false
  stopBtn.disabled = true
  setState('result')
}

stopBtn.addEventListener('click', stopRecording)
