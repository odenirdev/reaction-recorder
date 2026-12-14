import { describe, expect, it } from 'vitest'
import {
  dbToGain,
  formatDb,
  meterFill,
  mixGains,
  rms,
  sliderDbToGain,
  VIDEO_RANGE,
  VOICE_RANGE,
} from './db'

describe('db helpers', () => {
  it('converts dB to linear gain', () => {
    expect(dbToGain(0)).toBe(1)
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3)
    expect(dbToGain(12)).toBeCloseTo(3.981, 3)
  })

  it('mutes at the bottom of a slider', () => {
    expect(sliderDbToGain(-24, VOICE_RANGE)).toBe(0)
    expect(sliderDbToGain(-30, VIDEO_RANGE)).toBe(0)
  })

  it('follows the dB curve above the bottom', () => {
    expect(sliderDbToGain(0, VOICE_RANGE)).toBe(1)
    expect(sliderDbToGain(6, VOICE_RANGE)).toBeCloseTo(1.995, 3)
    expect(sliderDbToGain(-12, VOICE_RANGE)).toBeCloseTo(0.251, 3)
  })

  it('stacks the mic pre-gain on the voice only', () => {
    const gains = mixGains({ voiceDb: 6, videoDb: -30 }, 6)
    expect(gains.voice).toBeCloseTo(3.981, 3)
    expect(gains.source).toBe(0)
  })

  it('formats dB in pt-BR', () => {
    expect(formatDb(0)).toBe('0 dB')
    expect(formatDb(3)).toBe('+3 dB')
    expect(formatDb(-4.5)).toBe('−4,5 dB')
    expect(formatDb(-24, -24)).toBe('Mudo')
    expect(formatDb(-23.5, -24)).toBe('−23,5 dB')
  })

  it('measures RMS', () => {
    expect(rms(new Float32Array([0.5, -0.5]))).toBe(0.5)
    expect(rms(new Float32Array(0))).toBe(0)
  })

  it('maps −60…0 dBFS onto the meter', () => {
    expect(meterFill(1)).toBe(1)
    expect(meterFill(0.001)).toBeCloseTo(0, 10)
    expect(meterFill(0)).toBe(0)
    expect(meterFill(10 ** (-30 / 20))).toBeCloseTo(0.5, 10)
  })
})
