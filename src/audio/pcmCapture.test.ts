import { describe, expect, it } from 'vitest'
import { concatChunks } from './pcmCapture'

describe('concatChunks', () => {
  it('joins chunks in order', () => {
    const chunks = [new Float32Array([1, 2]), new Float32Array([3]), new Float32Array(0)]
    expect(Array.from(concatChunks(chunks))).toEqual([1, 2, 3])
  })

  it('returns an empty array for no chunks', () => {
    expect(concatChunks([])).toHaveLength(0)
  })
})
