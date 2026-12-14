import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

// JS side of ios/App/App/NativeAudioPlugin.swift (iOS app only).

export type AudioRoute = 'headphones' | 'bluetooth' | 'speaker'

/** AVAudioSession state; strings are AVFoundation raw values (e.g. 'AVAudioSessionModeVideoRecording'). */
export interface SessionSnapshot {
  category: string
  mode: string
  options: number
  /** Port types, e.g. 'MicrophoneBuiltIn', 'BluetoothHFP'. */
  inputs: string[]
  /** Port types, e.g. 'Headphones', 'BluetoothA2DPOutput', 'Speaker'. */
  outputs: string[]
  inputDataSource?: string
  /** Which built-in mic records: 'Bottom', 'Top', 'Front', 'Back'. */
  inputOrientation?: string
  sampleRate: number
  recording: boolean
  voiceProcessing: boolean
  fileFormat?: string
}

export interface NativeAudioPlugin {
  /** Configures the session for the current output route. Call before startMic. */
  /** `headsetMic`: a wired/USB headset mic is available to pick with setMic. */
  prepare(): Promise<{ route: AudioRoute; headsetMic: boolean; session: SessionSnapshot }>
  /** Records from the headset mic instead of the bottom mic, until it is unplugged. */
  setMic(opts: { headset: boolean }): Promise<SessionSnapshot>
  /** Resolves once audio flows; `startedAtMs` is the epoch time of the first sample. */
  startMic(): Promise<{ startedAtMs: number }>
  /** `path` is a file path in the app's tmp dir (lossless CAF). */
  stopMic(): Promise<{ path: string; startedAtMs: number; durationMs: number }>
  diagnostics(): Promise<SessionSnapshot>
  /** Final mp4 in the app's tmp dir: web frames + native mic + the source's own audio. */
  compose(opts: {
    /** file:// URI or path of the web recording (video only). */
    videoPath: string
    micPath: string
    /** See micOffsetSec() in compose.ts. */
    micOffsetSec: number
    /** The source video, for its audio; omit for no source audio. */
    sourcePath?: string
    /** Source time (s) at the first recorded frame. */
    sourceStartSec?: number
    micVolume: number
    sourceVolume: number
  }): Promise<{ path: string; uri: string }>
  addListener(
    event: 'sessionChange',
    fn: (e: { reason: string; session: SessionSnapshot }) => void,
  ): Promise<PluginListenerHandle>
  /** Voice level while recording: linear RMS 0…1, about 15 per second. */
  addListener(event: 'level', fn: (e: { rms: number }) => void): Promise<PluginListenerHandle>
  /** The take was discarded (call, Siri, media services reset). */
  addListener(
    event: 'interruption',
    fn: (e: { reason: string; wasRecording: boolean }) => void,
  ): Promise<PluginListenerHandle>
}

export const NativeAudio = registerPlugin<NativeAudioPlugin>('NativeAudio')
