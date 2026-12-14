import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startCountdown } from './countdown'

function start() {
  const ticks: number[] = []
  const onDone = vi.fn()
  const countdown = startCountdown({ from: 3, onTick: (n) => ticks.push(n), onDone })
  return { ticks, onDone, countdown }
}

describe('startCountdown', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('ticks 3, 2, 1 one second apart', () => {
    const { ticks, onDone } = start()
    expect(ticks).toEqual([3])
    vi.advanceTimersByTime(1000)
    expect(ticks).toEqual([3, 2])
    vi.advanceTimersByTime(1000)
    expect(ticks).toEqual([3, 2, 1])
    expect(onDone).not.toHaveBeenCalled()
  })

  it('fires onDone once at 3 s', () => {
    const { ticks, onDone } = start()
    vi.advanceTimersByTime(3000)
    expect(onDone).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5000)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(ticks).toEqual([3, 2, 1])
  })

  it('cancel stops ticks and onDone', () => {
    const { ticks, onDone, countdown } = start()
    vi.advanceTimersByTime(1500)
    countdown.cancel()
    vi.advanceTimersByTime(5000)
    expect(ticks).toEqual([3, 2])
    expect(onDone).not.toHaveBeenCalled()
  })

  it('cancel after done is a no-op', () => {
    const { onDone, countdown } = start()
    vi.advanceTimersByTime(3000)
    expect(() => countdown.cancel()).not.toThrow()
    expect(onDone).toHaveBeenCalledTimes(1)
  })
})
