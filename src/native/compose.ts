// Inputs for NativeAudio.compose(): how the native mic lines up with the web recording.

/** Constant correction (ms) tuned with the clap test; positive delays the voice. */
export const SYNC_CORRECTION_MS = 0

/**
 * Where the mic sits on the video's timeline, in seconds.
 * Positive: the mic started after the video; negative: before (its head is trimmed).
 */
export function micOffsetSec(micStartedAtMs: number, videoStartedAtMs: number): number {
  return (micStartedAtMs - videoStartedAtMs + SYNC_CORRECTION_MS) / 1000
}
