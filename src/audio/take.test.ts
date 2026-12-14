import { describe, expect, it } from 'vitest'
import { clipStart, contextToPerfMs, processedPerfMs, recorderOffsetSec } from './take'

describe('clipStart', () => {
  it('waits for a clip that starts later on the timeline', () => {
    expect(clipStart(2, 10, 0, 30)).toEqual({ delaySec: 2, offsetSec: 0, playSec: 10 })
  })

  it('starts inside a clip the playhead is already in', () => {
    expect(clipStart(2, 10, 5, 30)).toEqual({ delaySec: 0, offsetSec: 3, playSec: 7 })
  })

  it('trims the head and cuts the tail of a longer clip', () => {
    expect(clipStart(-3, 40, 0, 30)).toEqual({ delaySec: 0, offsetSec: 3, playSec: 30 })
  })

  it('returns null when nothing is left to play', () => {
    expect(clipStart(2, 10, 12, 30)).toBeNull()
    expect(clipStart(0, 10, 30, 30)).toBeNull()
  })

  it('places source audio that started mid-file', () => {
    expect(clipStart(-1.5, 100, 0, 20)).toEqual({ delaySec: 0, offsetSec: 1.5, playSec: 20 })
  })
})

describe('recorder timing', () => {
  it('converts context time to performance time', () => {
    expect(contextToPerfMs(10.5, { contextTime: 10, performanceTime: 5000 })).toBe(5500)
  })

  it('dates a processed frame on the render clock, not when it reaches the speaker', () => {
    expect(processedPerfMs(10, 10.5, 5000)).toBe(4500)
  })

  it('offsets the voice against the video start', () => {
    expect(recorderOffsetSec(1000, 1250)).toBeCloseTo(0.25)
    expect(recorderOffsetSec(1250, 1000)).toBeCloseTo(-0.25)
  })
})
