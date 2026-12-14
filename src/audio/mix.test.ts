import { describe, expect, it } from 'vitest'
import { decodeOptional } from './mix'

const blob = new Blob(['x'])

describe('decodeOptional', () => {
  it('resolves the decoded buffer', async () => {
    const buffer = {} as AudioBuffer
    await expect(decodeOptional({ decodeAudioData: async () => buffer }, blob)).resolves.toBe(buffer)
  })

  it('resolves undefined when the file has no audio', async () => {
    const ctx = {
      decodeAudioData: async (): Promise<AudioBuffer> => {
        throw new DOMException('no audio', 'EncodingError')
      },
    }
    await expect(decodeOptional(ctx, blob)).resolves.toBeUndefined()
  })
})
