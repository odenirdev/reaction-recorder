import { describe, expect, it } from 'vitest'
import { encodeWav, type PcmSource } from './wav'

function pcm(channels: number[][], sampleRate = 48000): PcmSource {
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels[0]?.length ?? 0,
    getChannelData: (c) => new Float32Array(channels[c] ?? []),
  }
}

const view = async (blob: Blob) => new DataView(await blob.arrayBuffer())
const samples = (v: DataView) => Array.from({ length: (v.byteLength - 44) / 2 }, (_, i) => v.getInt16(44 + i * 2, true))

describe('encodeWav', () => {
  it('writes a RIFF/WAVE header', async () => {
    const blob = encodeWav(pcm([[0, 0, 0], [0, 0, 0]]))
    expect(blob.type).toBe('audio/wav')
    expect(blob.size).toBe(44 + 12)
    const v = await view(blob)
    const ascii = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => v.getUint8(at + i)))
    expect([ascii(0), ascii(8), ascii(12), ascii(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
    expect(v.getUint32(4, true)).toBe(36 + 12)
    expect(v.getUint16(20, true)).toBe(1)
    expect(v.getUint16(22, true)).toBe(2)
    expect(v.getUint32(24, true)).toBe(48000)
    expect(v.getUint32(28, true)).toBe(192000)
    expect(v.getUint16(32, true)).toBe(4)
    expect(v.getUint16(34, true)).toBe(16)
    expect(v.getUint32(40, true)).toBe(12)
  })

  it('interleaves channels', async () => {
    const v = await view(encodeWav(pcm([[1, 0], [-1, 0.5]])))
    expect(samples(v)).toEqual([32767, -32768, 0, 16384])
  })

  it('clamps out-of-range samples', async () => {
    const v = await view(encodeWav(pcm([[1.8, -2.5]])))
    expect(samples(v)).toEqual([32767, -32768])
  })
})
