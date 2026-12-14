// iOS export: the rendered mix goes to compose() as a WAV, over the recorded video.

import { encodeWav } from '../audio/wav'
import type { Take } from '../audio/take'
import { clearCache, writeToCache } from './cacheFile'
import { NativeAudio } from './nativeAudio'

const TAKE_DIR = 'take'
/** Share of the progress bar spent writing files; compose() reports nothing. */
const WRITE_SHARE = 0.8

export async function exportNative(
  take: Take,
  mix: AudioBuffer,
  onProgress: (fraction: number) => void,
): Promise<{ path: string; uri: string }> {
  const wav = encodeWav(mix)
  const total = take.video.size + wav.size
  await clearCache(TAKE_DIR)
  const ext = take.video.type.includes('webm') ? 'webm' : 'mp4'
  const videoPath = await writeToCache(take.video, `${TAKE_DIR}/video.${ext}`, (f) =>
    onProgress((WRITE_SHARE * f * take.video.size) / total),
  )
  const micPath = await writeToCache(wav, `${TAKE_DIR}/mix.wav`, (f) =>
    onProgress((WRITE_SHARE * (take.video.size + f * wav.size)) / total),
  )
  // The mix already holds voice and source at their levels.
  const composed = await NativeAudio.compose({ videoPath, micPath, micOffsetSec: 0, micVolume: 1, sourceVolume: 0 })
  onProgress(1)
  return composed
}
