import { Filesystem } from '@capacitor/filesystem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { writeToCache } from './cacheFile'

vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: {
    writeFile: vi.fn(async () => ({ uri: 'file:///cache/take/mix.wav' })),
    appendFile: vi.fn(async () => undefined),
  },
}))

describe('writeToCache', () => {
  beforeEach(() => vi.clearAllMocks())

  it('reports progress after each 3 MiB chunk, ending at 1', async () => {
    const progress: number[] = []
    const uri = await writeToCache(new Blob([new Uint8Array(7 * 1024 * 1024)]), 'take/mix.wav', (f) => progress.push(f))

    expect(uri).toBe('file:///cache/take/mix.wav')
    expect(Filesystem.appendFile).toHaveBeenCalledTimes(2)
    expect(progress).toHaveLength(3)
    expect(progress[0]).toBeCloseTo(3 / 7)
    expect(progress[1]).toBeCloseTo(6 / 7)
    expect(progress[2]).toBe(1)
  })
})
