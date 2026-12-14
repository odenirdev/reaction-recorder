// Web export: copies the recorded video packets and encodes the rendered mix next to them.

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
} from 'mediabunny'
import type { Take } from './take'

export async function exportWeb(take: Take, mix: AudioBuffer, onProgress: (fraction: number) => void): Promise<Blob> {
  const mp4 = take.video.type.includes('mp4')
  const codec = mp4 ? 'aac' : 'opus'
  if (!(await canEncodeAudio(codec))) {
    throw new Error(`Este navegador não consegue codificar áudio ${codec.toUpperCase()}.`)
  }

  const input = new Input({ source: new BlobSource(take.video), formats: ALL_FORMATS })
  const target = new BufferTarget()
  const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target })
  const conversion = await Conversion.init({ input, output, audio: { discard: true }, composable: true })
  const audio = new AudioBufferSource({ codec, quality: new Quality({ bitrate: 192e3 }) })
  output.addAudioTrack(audio)
  conversion.onProgress = (progress) => onProgress(progress)

  await output.start()
  await Promise.all([conversion.execute(), audio.add(mix).then(() => audio.close())])
  await output.finalize()
  return new Blob([target.buffer!], { type: mp4 ? 'video/mp4' : 'video/webm' })
}
