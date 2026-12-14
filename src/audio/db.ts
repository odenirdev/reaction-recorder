// dB math for the mix sliders and the voice meter.

export interface SliderRange {
  min: number
  max: number
  default: number
}

export const VOICE_RANGE: SliderRange = { min: -24, max: 12, default: 6 }
export const VIDEO_RANGE: SliderRange = { min: -30, max: 6, default: 0 }
export const MIC_GAIN_RANGE: SliderRange = { min: -12, max: 12, default: 0 }
export const VIDEO_LEVEL_RANGE: SliderRange = { min: -30, max: 6, default: -4.5 }

export const dbToGain = (db: number): number => 10 ** (db / 20)

/**
 * Linear gain for a mix slider set to `db`.
 *
 * TODO(user): the bottom of the slider (`range.min`) must be silence (gain 0), and you may
 * snap to exactly 1 when `db` is within less than 1 dB of 0.
 */
export function sliderDbToGain(db: number, range: SliderRange): number {
  void range
  return dbToGain(db)
}

export interface Levels {
  voiceDb: number
  videoDb: number
}

/** `voicePreGainDb` is the mic gain not yet baked into the recorded voice. */
export function mixGains(levels: Levels, voicePreGainDb: number): { voice: number; source: number } {
  return {
    voice: dbToGain(voicePreGainDb) * sliderDbToGain(levels.voiceDb, VOICE_RANGE),
    source: sliderDbToGain(levels.videoDb, VIDEO_RANGE),
  }
}

/** "0 dB", "+3 dB", "−4,5 dB"; "Mudo" at or below `muteAt`. */
export function formatDb(db: number, muteAt?: number): string {
  if (muteAt !== undefined && db <= muteAt) return 'Mudo'
  const rounded = Math.round(db * 10) / 10
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : ''
  return `${sign}${String(Math.abs(rounded)).replace('.', ',')} dB`
}

export function rms(samples: Float32Array): number {
  if (!samples.length) return 0
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / samples.length)
}

/** Meter fill 0…1 for a linear RMS level: −60…0 dBFS, clamped. */
export function meterFill(rmsLinear: number): number {
  const db = 20 * Math.log10(rmsLinear)
  return Math.min(1, Math.max(0, 1 + db / 60))
}
