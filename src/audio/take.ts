// A recorded take and the timeline math shared by preview and export.

export interface Take {
  /** Recorded canvas, video only. */
  video: Blob
  voice: AudioBuffer
  /** Undefined when the source has no audio. */
  source?: AudioBuffer
  /** Voice start on the take timeline; negative trims its head. */
  voiceOffsetSec: number
  /** Source time at take time 0. */
  sourceStartSec: number
  /** Take length (recorder start → stop). */
  durationSec: number
  /** "Ganho do mic". The voice is recorded without it. */
  micGainDb: number
  /** "Brilho da voz": presence boost applied by the mixer. */
  presenceDb: number
}

/**
 * How to play, from `playheadSec`, a clip placed at `atSec` on a timeline that ends at `endSec`:
 * wait `delaySec`, start `offsetSec` into the clip, play `playSec`. Null when nothing is left.
 */
export function clipStart(
  atSec: number,
  clipDurationSec: number,
  playheadSec: number,
  endSec: number,
): { delaySec: number; offsetSec: number; playSec: number } | null {
  const from = Math.max(atSec, playheadSec)
  const playSec = Math.min(atSec + clipDurationSec, endSec) - from
  if (playSec <= 0) return null
  return { delaySec: from - playheadSec, offsetSec: from - atSec, playSec }
}

/** `AudioContext` time → `performance.now()` ms, given one instant read on both clocks. */
export function contextToPerfMs(contextTime: number, stamp: { contextTime: number; performanceTime: number }): number {
  return stamp.performanceTime + (contextTime - stamp.contextTime) * 1000
}

/**
 * When a captured frame was processed, in `performance.now()` ms. Not `getOutputTimestamp()`:
 * that dates when audio is *heard*, which adds the output latency (~140 ms on desktop) to the voice.
 */
export function processedPerfMs(contextTime: number, currentTime: number, nowMs: number): number {
  return contextToPerfMs(contextTime, { contextTime: currentTime, performanceTime: nowMs })
}

export function recorderOffsetSec(videoStartedPerfMs: number, voiceStartedPerfMs: number): number {
  return (voiceStartedPerfMs - videoStartedPerfMs) / 1000
}
