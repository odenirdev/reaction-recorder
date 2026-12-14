import { describe, expect, it } from 'vitest'
import { micOffsetSec } from './compose'

describe('micOffsetSec', () => {
  it('is negative when the mic started before the video', () => {
    expect(micOffsetSec(1_000, 1_512)).toBeCloseTo(-0.512)
  })

  it('is positive when the mic started after the video', () => {
    expect(micOffsetSec(2_250, 2_000)).toBeCloseTo(0.25)
  })
})
