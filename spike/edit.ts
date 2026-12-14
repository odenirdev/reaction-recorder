// Edit screen: the recorded video with a live mix preview, two level sliders, and save.

import { Capacitor } from '@capacitor/core'
import { Share } from '@capacitor/share'
import { formatDb, VIDEO_RANGE, VOICE_RANGE, type Levels, type SliderRange } from '../src/audio/db'
import { createMixBus, measureMasterGain, playClips, renderMix, type MixBus } from '../src/audio/mix'
import type { Take } from '../src/audio/take'
import { exportNative } from '../src/native/exportNative'
import { audioContext } from './capture'
import { $, log, setState, showError } from './screen'

const video = $<HTMLVideoElement>('preview')
const playBtn = $<HTMLButtonElement>('play')
const scrub = $<HTMLInputElement>('scrub')
const timeEl = $<HTMLSpanElement>('time')
const voiceInput = $<HTMLInputElement>('voiceLevel')
const sourceInput = $<HTMLInputElement>('sourceLevel')
const newVideoBtn = $<HTMLButtonElement>('newVideo')
const saveBtn = $<HTMLButtonElement>('save')
const toast = $<HTMLDivElement>('toast')

let current: { take: Take; bus: MixBus; url: string } | undefined
let stopClips: (() => void) | undefined
let frame = 0
let saving = false
let share: (() => Promise<void>) | undefined
let downloadUrl: string | undefined
let onNewVideo: () => void = () => {}

/** "Novo vídeo" was tapped; the edit screen is already closed. */
export function onNewVideoRequested(fn: () => void): void {
  onNewVideo = fn
}

export const currentLevels = (): Levels => ({ voiceDb: Number(voiceInput.value), videoDb: Number(sourceInput.value) })

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

function showPosition() {
  if (!current) return
  scrub.value = String(video.currentTime)
  timeEl.textContent = `${clock(video.currentTime)}/${clock(current.take.durationSec)}`
}

function showLevels() {
  $('voiceLevelVal').textContent = formatDb(Number(voiceInput.value), VOICE_RANGE.min)
  $('sourceLevelVal').textContent = current?.take.source
    ? formatDb(Number(sourceInput.value), VIDEO_RANGE.min)
    : 'Sem áudio'
}

// The gain to the target loudness depends on the sliders, so it is measured again after each
// change. Only the latest measurement is applied.
let loudnessRequest = 0

function refreshLoudness() {
  if (!current) return
  const { take, bus } = current
  const request = ++loudnessRequest
  measureMasterGain(take, currentLevels()).then(
    (gain) => {
      if (request === loudnessRequest && current?.bus === bus) bus.setMasterGain(gain)
    },
    (e: unknown) => showError(e, 'loudness'),
  )
}

function setRange(input: HTMLInputElement, range: SliderRange, value: number) {
  input.min = String(range.min)
  input.max = String(range.max)
  input.value = String(value)
}

export function openEdit(take: Take, initialVideoDb: number): void {
  const ctx = audioContext()
  setRange(voiceInput, VOICE_RANGE, VOICE_RANGE.default)
  setRange(sourceInput, VIDEO_RANGE, initialVideoDb)
  sourceInput.disabled = !take.source
  const url = URL.createObjectURL(take.video)
  current = { take, url, bus: createMixBus(ctx, take, currentLevels(), ctx.destination) }
  scrub.max = String(take.durationSec)
  video.muted = true
  video.src = url
  // iOS shows no frame until the first seek.
  video.addEventListener('loadedmetadata', () => (video.currentTime = 0.001), { once: true })
  toast.hidden = true
  showLevels()
  showPosition()
  setState('edit')
  refreshLoudness()
}

function stopAudio() {
  stopClips?.()
  stopClips = undefined
  cancelAnimationFrame(frame)
}

// Stopping first means there is never more than one copy of the voice.
function startAudio() {
  stopAudio()
  if (!current) return
  stopClips = playClips(audioContext(), current.bus, current.take, video.currentTime)
  const tick = () => {
    showPosition()
    frame = requestAnimationFrame(tick)
  }
  tick()
}

export function closeEdit(): void {
  stopAudio()
  video.pause()
  video.removeAttribute('src')
  video.load()
  current?.bus.dispose()
  if (current) URL.revokeObjectURL(current.url)
  current = undefined
  if (downloadUrl) URL.revokeObjectURL(downloadUrl)
  downloadUrl = undefined
  share = undefined
  toast.hidden = true
}

// `playing`, not `play`: audio starts when the picture actually moves.
video.addEventListener('playing', startAudio)
video.addEventListener('seeked', () => {
  if (video.paused) showPosition()
  else startAudio()
})
for (const type of ['pause', 'ended', 'waiting', 'seeking'] as const) video.addEventListener(type, stopAudio)
video.addEventListener('play', () => {
  playBtn.textContent = '❚❚'
  playBtn.ariaLabel = 'Pausar'
})
video.addEventListener('pause', () => {
  playBtn.textContent = '▶'
  playBtn.ariaLabel = 'Tocar'
  showPosition()
})

playBtn.addEventListener('click', () => {
  if (!video.paused) return video.pause()
  audioContext()
    .resume()
    .then(() => video.play())
    // A pause tapped before playback began rejects play().
    .catch((e: unknown) => (e as Error).name === 'AbortError' || showError(e, 'preview'))
})
scrub.addEventListener('input', () => {
  video.currentTime = Number(scrub.value)
})
for (const input of [voiceInput, sourceInput]) {
  input.addEventListener('input', () => {
    current?.bus.setLevels(currentLevels())
    showLevels()
  })
  // On release: re-measure, and restart so muting or unmuting the voice updates the ducking.
  input.addEventListener('change', () => {
    refreshLoudness()
    if (!video.paused) startAudio()
  })
}

newVideoBtn.addEventListener('click', () => {
  closeEdit()
  onNewVideo()
})

// --- save ---

function setSaving(value: boolean) {
  saving = value
  saveBtn.disabled = newVideoBtn.disabled = voiceInput.disabled = value
  sourceInput.disabled = value || !current?.take.source
  if (!value) saveBtn.textContent = 'Salvar'
}

const showProgress = (fraction: number) => {
  saveBtn.textContent = `Salvando… ${Math.round(fraction * 100)}%`
}

// Dismissing the share sheet rejects; that is not a failure.
function shareFile(uri: string): Promise<void> {
  return Share.share({ files: [uri] }).then(
    () => {},
    (e: unknown) => {
      if (!/cancel/i.test(e instanceof Error ? e.message : String(e))) throw e
    },
  )
}

async function save() {
  if (saving || !current) return
  const { take } = current
  setSaving(true)
  video.pause()
  toast.hidden = true
  const levels = currentLevels()
  try {
    showProgress(0)
    const start = performance.now()
    const mix = await renderMix(take, levels)
    if (Capacitor.isNativePlatform()) {
      const { uri } = await exportNative(take, mix, showProgress)
      share = () => shareFile(uri)
    } else {
      // Loaded on demand: the iOS app never needs the muxer.
      const { exportWeb } = await import('../src/audio/exportWeb')
      const blob = await exportWeb(take, mix, showProgress)
      if (downloadUrl) URL.revokeObjectURL(downloadUrl)
      const href = (downloadUrl = URL.createObjectURL(blob))
      const name = `reacao.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`
      share = async () => {
        const a = document.createElement('a')
        a.href = href
        a.download = name
        a.click()
      }
    }
    log(`export: ${((performance.now() - start) / 1000).toFixed(1)} s for a ${take.durationSec.toFixed(1)} s take`)
    await share()
    toast.hidden = false
  } catch (e) {
    showError(e, 'save')
  } finally {
    setSaving(false)
  }
}

saveBtn.addEventListener('click', () => void save())
$<HTMLButtonElement>('toastShare').addEventListener('click', () => {
  share?.().catch((e: unknown) => showError(e, 'share'))
})
