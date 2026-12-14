import { describe, expect, it } from 'vitest'
import { gainToTarget, measureLoudness } from './loudness'

const RATE = 48000

const sine = (amplitude: number, seconds: number) =>
  Float32Array.from({ length: RATE * seconds }, (_, i) => amplitude * Math.sin((2 * Math.PI * 997 * i) / RATE))

describe('measureLoudness', () => {
  it('reads a full-scale 997 Hz sine in one channel as -3.01 LUFS (BS.1770)', () => {
    expect(measureLoudness([sine(1, 2)], RATE)).toBeCloseTo(-3.01, 1)
  })

  it('sums the channels', () => {
    const tone = sine(1, 2)
    expect(measureLoudness([tone, tone], RATE)).toBeCloseTo(0, 1)
  })

  it('gates out silence', () => {
    const samples = new Float32Array(RATE * 10)
    samples.set(sine(0.1, 2))
    expect(measureLoudness([samples], RATE)).toBeCloseTo(-23, 0)
  })

  it('reports silence as -Infinity', () => {
    expect(measureLoudness([new Float32Array(RATE)], RATE)).toBe(-Infinity)
  })

  it('measures clips shorter than one block', () => {
    expect(measureLoudness([sine(0.1, 1).subarray(0, 9600)], RATE)).toBeCloseTo(-23, 0)
  })
})

describe('gainToTarget', () => {
  it('returns the linear gain that reaches the target', () => {
    expect(gainToTarget(-24, -18, 24)).toBeCloseTo(1.995, 3)
    expect(gainToTarget(-12, -18, 24)).toBeCloseTo(0.501, 3)
  })

  it('caps the boost', () => {
    expect(gainToTarget(-45, -18, 12)).toBeCloseTo(3.981, 3)
  })

  it('leaves near-silence alone instead of amplifying noise', () => {
    expect(gainToTarget(-60, -18, 24)).toBe(1)
    expect(gainToTarget(-Infinity, -18, 24)).toBe(1)
  })
})
