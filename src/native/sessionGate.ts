import type { AudioRoute, SessionSnapshot } from './nativeAudio'

// Raw AVFoundation values, as NativeAudioPlugin.swift reports them.
export const PLAY_AND_RECORD = 'AVAudioSessionCategoryPlayAndRecord'
export const MODE_VIDEO_RECORDING = 'AVAudioSessionModeVideoRecording'
export const BUILT_IN_MIC = 'MicrophoneBuiltIn'

/**
 * Native-audio gate (spec, Plan order step 1): while a take records, is the session
 * still the one `prepare()` set for `route`, or did WebKit (opening the camera,
 * playing the <video>) reconfigure it?
 *
 * Returns human-readable problems; an empty list means the gate passes.
 */
export function sessionProblems(route: AudioRoute, s: SessionSnapshot): string[] {
  // Strict: any drift from prepare()'s session fails the gate.
  const headphones = route !== 'speaker'
  const problems: string[] = []
  if (s.category !== PLAY_AND_RECORD) problems.push(`category is ${s.category}`)
  if (headphones && s.mode !== MODE_VIDEO_RECORDING) problems.push(`mode is ${s.mode}`)
  if (!s.inputs.every((i) => i === BUILT_IN_MIC)) problems.push(`input is ${s.inputs.join(', ') || 'none'}`)
  // The engine only exists during a take; before it, there is no voice processing to read.
  if (s.recording && s.voiceProcessing !== !headphones) {
    problems.push(`voice processing is ${s.voiceProcessing ? 'on' : 'off'}`)
  }
  return problems
}
