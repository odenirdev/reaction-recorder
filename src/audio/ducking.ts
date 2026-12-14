// Gain curve that lowers the source while the voice speaks. The take is already recorded,
// so the curve starts falling before each phrase instead of reacting to it.

/** Curve points per second. */
export const CURVE_RATE = 100

const DEPTH_DB = -6
const ATTACK_SEC = 0.15
const HOLD_SEC = 0.3
const RELEASE_SEC = 0.6
/** Shorter bursts are clicks or bumps, not speech. */
const MIN_SPEECH_SEC = 0.03

export interface DuckingTimeline {
  /** Voice start on the take timeline. */
  offsetSec: number
  durationSec: number
  /** Voice RMS above this counts as speech. */
  thresholdDb: number
}

/** [start, end] in voice seconds. */
function speechSpans(voice: Float32Array, sampleRate: number, thresholdDb: number): [number, number][] {
  const frame = Math.round(sampleRate / CURVE_RATE)
  const threshold = 10 ** (thresholdDb / 20)
  const spans: [number, number][] = []
  let start = -1
  for (let from = 0; from <= voice.length; from += frame) {
    const to = Math.min(from + frame, voice.length)
    let sum = 0
    for (let i = from; i < to; i++) sum += voice[i] * voice[i]
    const speaking = to > from && Math.sqrt(sum / (to - from)) > threshold
    if (speaking && start < 0) start = from / sampleRate
    if (!speaking && start >= 0) {
      const end = from / sampleRate
      if (end - start >= MIN_SPEECH_SEC) spans.push([start, end])
      start = -1
    }
  }
  if (start >= 0) spans.push([start, voice.length / sampleRate])
  return spans
}

/** One gain per 1/CURVE_RATE s of the take, 1 where nothing is said. */
export function duckingCurve(voice: Float32Array, sampleRate: number, timeline: DuckingTimeline): Float32Array {
  const curve = new Float32Array(Math.ceil(timeline.durationSec * CURVE_RATE) + 1).fill(1)
  for (const [start, end] of speechSpans(voice, sampleRate, timeline.thresholdDb)) {
    const down = start + timeline.offsetSec
    const up = end + timeline.offsetSec + HOLD_SEC
    const first = Math.max(0, Math.floor((down - ATTACK_SEC) * CURVE_RATE))
    const last = Math.min(curve.length - 1, Math.ceil((up + RELEASE_SEC) * CURVE_RATE))
    for (let i = first; i <= last; i++) {
      const t = i / CURVE_RATE
      // 0 = untouched, 1 = fully ducked; linear in dB on both ramps.
      const amount = Math.max(0, Math.min(1, 1 - (down - t) / ATTACK_SEC, 1 - (t - up) / RELEASE_SEC))
      // Overlapping phrases keep the deeper of the two, so short pauses do not pump.
      curve[i] = Math.min(curve[i], 10 ** ((DEPTH_DB * amount) / 20))
    }
  }
  return curve
}
