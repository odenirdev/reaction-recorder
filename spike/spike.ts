// Throwaway iOS spike: entry point and the Ready → countdown → recording → edit flow.
// See capture.ts (recording), compositor.ts (canvas) and edit.ts (mix preview and save).

import { Capacitor } from '@capacitor/core'
import { formatDb } from '../src/audio/db'
import { startCountdown } from '../src/countdown'
import {
  armRecording,
  beginRecording,
  disarmRecording,
  finishRecording,
  getNativeRoute,
  getStartedAt,
  interrupted,
  isRecording,
  onDeviceChange,
  onInterruption,
  onVoiceLevel,
  openCamera,
  prepareNative,
  releaseCamera,
  setHeadsetMic,
  setMicGain,
  setPresence,
} from './capture'
import { bindTimer, canvas, media, startCompositor } from './compositor'
import { onNewVideoRequested, openEdit } from './edit'
import { $, configureReport, log, setState, showError, showReport } from './screen'

const fileInput = $<HTMLInputElement>('file')
const startBtn = $<HTMLButtonElement>('start')
const stopBtn = $<HTMLButtonElement>('stop')
const sheet = $<HTMLElement>('sheet')
const countdownEl = $<HTMLDivElement>('countdown')
const videoLevelInput = $<HTMLInputElement>('videoLevel')
const native = Capacitor.isNativePlatform()

const state = () => document.body.dataset.state

// --- audio sheet ---

$<HTMLButtonElement>('openSheet').addEventListener('click', () => (sheet.hidden = false))
$<HTMLButtonElement>('closeSheet').addEventListener('click', () => (sheet.hidden = true))
$<HTMLButtonElement>('diagnostics').addEventListener('click', () => showReport('Diagnóstico', '', []))

function bindSlider(id: string, format: (v: number) => string, apply: (v: number) => void) {
  const input = $<HTMLInputElement>(id)
  const update = () => {
    $(`${id}Val`).textContent = format(Number(input.value))
    apply(Number(input.value))
  }
  input.addEventListener('input', update)
  update() // the browser may restore a value across reloads
}
bindSlider('micGain', formatDb, setMicGain)
bindSlider('videoLevel', formatDb, () => {})
// Presence boost on the voice to offset the highs iOS voice processing cuts.
bindSlider('presence', (v) => `${v} dB`, setPresence)

// --- microphone ---

const micCard = $('micCard')
const headsetMicInput = $<HTMLInputElement>('headsetMic')
// Unset until the user answers the card; unanswered records from the iPhone.
let headsetAnswer: boolean | undefined

async function prepareAudio() {
  const { route, headsetMic } = await prepareNative()
  if (!headsetMic) headsetAnswer = undefined
  $('routeHint').hidden = route !== 'speaker'
  micCard.hidden = !headsetMic || headsetAnswer !== undefined
  $('headsetMicRow').hidden = !headsetMic
  $('dragHint').hidden = !micCard.hidden
  headsetMicInput.checked = headsetAnswer === true
}

async function chooseMic(headset: boolean) {
  try {
    await setHeadsetMic(headset)
    headsetAnswer = headset
  } catch (e) {
    showError(e, 'choose microphone')
  }
  headsetMicInput.checked = headsetAnswer === true
  micCard.hidden = headsetAnswer !== undefined || micCard.hidden
  $('dragHint').hidden = !micCard.hidden
}

$<HTMLButtonElement>('useHeadsetMic').addEventListener('click', () => void chooseMic(true))
$<HTMLButtonElement>('usePhoneMic').addEventListener('click', () => void chooseMic(false))
headsetMicInput.addEventListener('change', () => void chooseMic(headsetMicInput.checked))
onDeviceChange(() => {
  if (state() === 'ready') void prepareAudio().catch((e: unknown) => showError(e, 'prepare audio session'))
})

// --- ready ---

/** Live camera for positioning the bubble; on iOS the audio session is configured first. */
async function openReady() {
  setState('ready')
  // On iOS the session must be configured before the mic can start.
  startBtn.disabled = native
  if (native) {
    try {
      await prepareAudio()
    } catch (e) {
      return showError(e, 'prepare audio session')
    } finally {
      startBtn.disabled = false
    }
  }
  await openCamera().catch((e: unknown) => showError(e, 'open camera'))
}

// iOS decodes no frame of a video that never played: play it muted for an instant.
async function primeFirstFrame() {
  media.muted = true
  try {
    await media.play()
    media.pause()
    media.currentTime = 0
  } catch (e) {
    log(`first frame: ${(e as Error).name}: ${(e as Error).message}`)
  } finally {
    media.muted = false
  }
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
      void openReady()
    },
    { once: true },
  )
  // Keep the compositor running from the first frame so the bubble can be positioned before recording.
  media.addEventListener('loadeddata', startCompositor, { once: true })
  void primeFirstFrame()
})

// --- countdown and recording ---

// Identifies the Record tap in progress, so a late promise from a cancelled one is ignored.
let attempt: object | undefined
let countdown: { cancel(): void } | undefined
let finishing = false

function record() {
  sheet.hidden = true
  const armed = armRecording() // first, so it runs inside the tap
  const mine = (attempt = {})
  countdownEl.textContent = ''
  setState('countdown')
  startBtn.ariaLabel = 'Cancelar'
  armed.then(
    () => {
      if (attempt !== mine) return
      countdown = startCountdown({
        from: 3,
        onTick: (n) => (countdownEl.textContent = String(n)),
        onDone: () => void begin(mine),
      })
    },
    (e: unknown) => {
      if (attempt !== mine) return
      void abort()
      showError(e, 'start recording')
    },
  )
}

/** Back to Ready without a take. */
async function abort() {
  attempt = undefined
  countdown?.cancel()
  setState('ready')
  startBtn.ariaLabel = 'Gravar'
  startBtn.disabled = true
  await disarmRecording()
  startBtn.disabled = false
}

async function begin(mine: object) {
  setState('recording')
  startBtn.ariaLabel = 'Gravar'
  stopBtn.disabled = true
  $('timer').textContent = '● 0:00'
  try {
    await beginRecording(() => void finish())
    if (attempt === mine) stopBtn.disabled = false
    else if (!finishing) await disarmRecording() // aborted while the recorders were starting
  } catch (e) {
    void abort()
    showError(e, 'start recording')
  }
}

async function finish() {
  if (finishing) return
  finishing = true
  attempt = undefined
  sheet.hidden = true
  stopBtn.disabled = true
  const done = finishRecording()
  $('timer').textContent = 'Preparando…'
  try {
    const take = await done
    releaseCamera()
    openEdit(take, Number(videoLevelInput.value))
  } catch (e) {
    void openReady()
    showError(e, 'finish recording')
  } finally {
    finishing = false
  }
}

startBtn.addEventListener('click', () => (state() === 'countdown' ? void abort() : record()))
stopBtn.addEventListener('click', () => void finish())
onNewVideoRequested(() => void openReady())

onVoiceLevel((fill) => ($('meterFill').style.transform = `scaleX(${fill})`))
onInterruption(() => {
  if (isRecording()) return void finish() // finishRecording() reports it
  if (state() !== 'countdown' && state() !== 'recording') return
  void abort()
  showError(interrupted(), 'recording interrupted')
})

bindTimer(getStartedAt)
configureReport({
  route: getNativeRoute,
  // An unexpected error must not leave the screen stuck between states.
  recover: () => {
    if (isRecording() || finishing) return
    if (state() === 'countdown' || state() === 'recording') void abort()
  },
})
