import { describe, expect, it } from 'vitest'
import type { SessionSnapshot } from './nativeAudio'
import { BUILT_IN_MIC, MODE_VIDEO_RECORDING, PLAY_AND_RECORD, sessionProblems } from './sessionGate'

const headphones: SessionSnapshot = {
  category: PLAY_AND_RECORD,
  mode: MODE_VIDEO_RECORDING,
  options: 0,
  inputs: [BUILT_IN_MIC],
  outputs: ['Headphones'],
  sampleRate: 48000,
  recording: true,
  voiceProcessing: false,
}

describe('sessionProblems', () => {
  it('passes when the session is what prepare() set for headphones', () => {
    expect(sessionProblems('headphones', headphones)).toEqual([])
  })

  it('fails when WebKit switches the category', () => {
    const s = { ...headphones, category: 'AVAudioSessionCategoryPlayback' }
    expect(sessionProblems('headphones', s)).toEqual([expect.stringContaining('category')])
  })

  it('fails when the mode leaves videoRecording on headphones', () => {
    const s = { ...headphones, mode: 'AVAudioSessionModeVoiceChat' }
    expect(sessionProblems('bluetooth', s)).toEqual([expect.stringContaining('mode')])
  })

  it('fails when voice processing turns on with headphones', () => {
    expect(sessionProblems('headphones', { ...headphones, voiceProcessing: true })).toEqual([
      expect.stringContaining('voice processing'),
    ])
  })

  it('fails when AirPods fall back to the HFP call mic', () => {
    const s = { ...headphones, inputs: ['BluetoothHFP'], outputs: ['BluetoothHFP'] }
    expect(sessionProblems('bluetooth', s)).toEqual([expect.stringContaining('input')])
  })

  it('expects voice processing on and any mode on the speaker route', () => {
    const speaker = { ...headphones, mode: 'AVAudioSessionModeDefault', outputs: ['Speaker'], voiceProcessing: true }
    expect(sessionProblems('speaker', speaker)).toEqual([])
    expect(sessionProblems('speaker', { ...speaker, voiceProcessing: false })).toEqual([
      expect.stringContaining('voice processing'),
    ])
  })

  it('ignores voice processing before the take starts', () => {
    // Before startMic there is no engine, so the plugin reports voiceProcessing: false.
    const speaker = { ...headphones, mode: 'AVAudioSessionModeDefault', recording: false }
    expect(sessionProblems('speaker', speaker)).toEqual([])
  })
})
