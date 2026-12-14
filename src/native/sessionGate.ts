import type { AudioRoute, SessionSnapshot } from './nativeAudio'

// Raw AVFoundation values, as NativeAudioPlugin.swift reports them.
export const PLAY_AND_RECORD = 'AVAudioSessionCategoryPlayAndRecord'
export const MODE_VIDEO_RECORDING = 'AVAudioSessionModeVideoRecording'
export const BUILT_IN_MIC = 'MicrophoneBuiltIn'
export const MIC_BOTTOM = 'Bottom'
/** Wired and USB headset mics. Bluetooth mics are call quality and never picked. */
export const HEADSET_MICS = ['MicrophoneWired', 'USBAudio']

/**
 * Native-audio gate (spec, Plan order step 1): while a take records, is the session
 * still the one `prepare()` set for `route`, or did WebKit (opening the camera,
 * playing the <video>) reconfigure it?
 *
 * Returns human-readable problems; an empty list means the gate passes.
 */
export function sessionProblems(route: AudioRoute, s: SessionSnapshot, headsetMic = false): string[] {
  // Strict: any drift from prepare()'s session fails the gate.
  const headphones = route !== 'speaker'
  const problems: string[] = []
  if (s.category !== PLAY_AND_RECORD) problems.push(`category is ${s.category}`)
  if (headphones && s.mode !== MODE_VIDEO_RECORDING) problems.push(`mode is ${s.mode}`)
  const expected = headsetMic ? HEADSET_MICS : [BUILT_IN_MIC]
  if (!s.inputs.every((i) => expected.includes(i))) problems.push(`input is ${s.inputs.join(', ') || 'none'}`)
  if (!headsetMic && s.inputOrientation && s.inputOrientation !== MIC_BOTTOM) {
    problems.push(`mic orientation is ${s.inputOrientation}`)
  }
  // The engine only exists during a take; before it, there is no voice processing to read.
  if (s.recording && s.voiceProcessing !== !headphones) {
    problems.push(`voice processing is ${s.voiceProcessing ? 'on' : 'off'}`)
  }
  return problems
}
