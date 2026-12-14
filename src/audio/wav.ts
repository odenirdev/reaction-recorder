// 16-bit PCM WAV, the lossless hand-off from the web mix to the native compose().

export type PcmSource = Pick<AudioBuffer, 'numberOfChannels' | 'sampleRate' | 'length' | 'getChannelData'>

const HEADER_BYTES = 44

export function encodeWav(pcm: PcmSource): Blob {
  const { numberOfChannels, sampleRate, length } = pcm
  const blockAlign = numberOfChannels * 2
  const dataBytes = length * blockAlign
  const view = new DataView(new ArrayBuffer(HEADER_BYTES + dataBytes))
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, HEADER_BYTES - 8 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, numberOfChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, dataBytes, true)

  for (let c = 0; c < numberOfChannels; c++) {
    const samples = pcm.getChannelData(c)
    for (let i = 0; i < length; i++) {
      const s = Math.min(1, Math.max(-1, samples[i]!))
      view.setInt16(HEADER_BYTES + i * blockAlign + c * 2, Math.round(s * (s < 0 ? 0x8000 : 0x7fff)), true)
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' })
}
