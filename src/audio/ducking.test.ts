import { describe, expect, it } from 'vitest'
import { CURVE_RATE, duckingCurve } from './ducking'

const RATE = 8000
const DUCKED = 10 ** (-6 / 20)

/** Silence with a tone between `fromSec` and `toSec`. */
function voice(seconds: number, fromSec: number, toSec: number) {
  const samples = new Float32Array(RATE * seconds)
  for (let i = fromSec * RATE; i < toSec * RATE; i++) samples[i] = i % 2 ? 0.2 : -0.2
  return samples
}

const at = (curve: Float32Array, sec: number) => curve[Math.round(sec * CURVE_RATE)]

describe('duckingCurve', () => {
  const curve = duckingCurve(voice(6, 2, 3), RATE, { offsetSec: 0, durationSec: 6, thresholdDb: -40 })

  it('leaves the source alone away from speech', () => {
    expect(at(curve, 1)).toBe(1)
    expect(at(curve, 5)).toBe(1)
  })

  it('is already down when speech starts', () => {
    expect(at(curve, 1.92)).toBeLessThan(1)
    expect(at(curve, 1.92)).toBeGreaterThan(DUCKED)
    expect(at(curve, 2)).toBeCloseTo(DUCKED, 3)
  })

  it('holds briefly, then releases gradually', () => {
    expect(at(curve, 3.25)).toBeCloseTo(DUCKED, 3)
    expect(at(curve, 3.6)).toBeGreaterThan(DUCKED)
    expect(at(curve, 3.6)).toBeLessThan(1)
    expect(at(curve, 4)).toBe(1)
  })

  it('places the voice on the take timeline', () => {
    const late = duckingCurve(voice(6, 2, 3), RATE, { offsetSec: 1, durationSec: 8, thresholdDb: -40 })
    expect(at(late, 2)).toBe(1)
    expect(at(late, 3.5)).toBeCloseTo(DUCKED, 3)
  })

  it('ignores clicks shorter than speech', () => {
    const click = duckingCurve(voice(6, 2, 2.01), RATE, { offsetSec: 0, durationSec: 6, thresholdDb: -40 })
    expect(click.every((g) => g === 1)).toBe(true)
  })

  it('covers the whole take', () => {
    expect(curve.length).toBe(6 * CURVE_RATE + 1)
  })
})
