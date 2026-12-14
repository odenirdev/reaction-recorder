// One Web Audio mix graph, used live for the preview and offline for the export,
// so what is heard is what gets saved.

import { createMixLimiter, createVoiceCompressor, withoutMakeupGain } from './dynamics'
import { mixGains, VOICE_RANGE, type Levels } from './db'
import { CURVE_RATE, duckingCurve } from './ducking'
import { gainToTarget, measureLoudness } from './loudness'
import { clipStart, type Take } from './take'

/** Integrated loudness of the saved mix, the usual level for social video. */
const OUTPUT_LUFS = -14
/** Voice and source are both brought here first, so the sliders mean the same on every take. */
const STEM_LUFS = -18
/** Frames this far under the voice's own loudness are not speech. */
const SPEECH_BELOW_LUFS = 12
const SPEECH_FLOOR_DB = -55

interface Analysis {
  voiceLevel: number
  sourceLevel: number
  duck: Float32Array
}

const channelsOf = (buffer: AudioBuffer) =>
  Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))

// Measured once per take; the preview and every export pass reuse it.
const analyses = new WeakMap<Take, Analysis>()

function analyze(take: Take): Analysis {
  let analysis = analyses.get(take)
  if (analysis) return analysis
  const voiceLufs = measureLoudness(channelsOf(take.voice), take.voice.sampleRate)
  const sourceLufs = take.source ? measureLoudness(channelsOf(take.source), take.source.sampleRate) : -Infinity
  analysis = {
    voiceLevel: gainToTarget(voiceLufs, STEM_LUFS, 24),
    sourceLevel: gainToTarget(sourceLufs, STEM_LUFS, 12),
    duck: duckingCurve(take.voice.getChannelData(0), take.voice.sampleRate, {
      offsetSec: take.voiceOffsetSec,
      durationSec: take.durationSec,
      thresholdDb: Math.max(voiceLufs - SPEECH_BELOW_LUFS, SPEECH_FLOOR_DB),
    }),
  }
  analyses.set(take, analysis)
  return analysis
}

export interface MixBus {
  voiceInput: AudioNode
  sourceInput: AudioNode
  /** Automated by `playClips` while the voice speaks. */
  duck: AudioParam
  /** False when the voice is muted, so the source is not lowered for nothing. */
  ducks(): boolean
  setLevels(levels: Levels): void
  /** Gain that brings the whole mix to OUTPUT_LUFS; see `measureMasterGain`. */
  setMasterGain(gain: number): void
  dispose(): void
}

/**
 * voice → level → low cut → presence → compressor → voiceGain ┐
 * source → level → duck → sourceGain ─────────────────────────┤ → master → limiter → destination.
 */
export function createMixBus(
  ctx: BaseAudioContext,
  take: Take,
  levels: Levels,
  destination: AudioNode,
  { limit = true, masterGain = 1 } = {},
): MixBus {
  const { voiceLevel, sourceLevel } = analyze(take)
  const gain = (value: number) => {
    const node = ctx.createGain()
    node.gain.value = value
    return node
  }

  const master = gain(masterGain)
  const output: AudioNode[] = [master]
  if (limit) {
    const limiter = createMixLimiter(ctx)
    master.connect(limiter)
    const trim = withoutMakeupGain(ctx, limiter)
    trim.connect(destination)
    output.push(limiter, trim)
  } else {
    master.connect(destination)
  }

  // Set directly: a ramp from unity would be audible at the start of the export.
  const initial = mixGains(levels, take.micGainDb)

  const voiceLeveler = gain(voiceLevel)
  const lowCut = ctx.createBiquadFilter()
  lowCut.type = 'highpass'
  lowCut.frequency.value = 90
  const presence = ctx.createBiquadFilter()
  presence.type = 'peaking'
  presence.frequency.value = 4000
  presence.Q.value = 0.8
  presence.gain.value = take.presenceDb
  const compressor = createVoiceCompressor(ctx)
  const voiceGain = gain(initial.voice)
  voiceLeveler.connect(lowCut).connect(presence).connect(compressor)
  const compressorTrim = withoutMakeupGain(ctx, compressor)
  compressorTrim.connect(voiceGain).connect(master)

  const sourceLeveler = gain(sourceLevel)
  const duck = gain(1)
  const sourceGain = gain(initial.source)
  sourceLeveler.connect(duck).connect(sourceGain).connect(master)

  let voiceDb = levels.voiceDb
  return {
    voiceInput: voiceLeveler,
    sourceInput: sourceLeveler,
    duck: duck.gain,
    ducks: () => voiceDb > VOICE_RANGE.min,
    setLevels(next) {
      voiceDb = next.voiceDb
      const gains = mixGains(next, take.micGainDb)
      voiceGain.gain.setTargetAtTime(gains.voice, ctx.currentTime, 0.015)
      sourceGain.gain.setTargetAtTime(gains.source, ctx.currentTime, 0.015)
    },
    setMasterGain(value) {
      master.gain.setTargetAtTime(value, ctx.currentTime, 0.05)
    },
    dispose() {
      const voice = [voiceLeveler, lowCut, presence, compressor, compressorTrim, voiceGain]
      for (const node of [...voice, sourceLeveler, duck, sourceGain, ...output]) node.disconnect()
    },
  }
}

/** Plays the take's audio from `playheadSec`. Returns a stop function, safe to call twice. */
export function playClips(ctx: BaseAudioContext, bus: MixBus, take: Take, playheadSec: number): () => void {
  const clips: [AudioBuffer | undefined, number, AudioNode][] = [
    [take.voice, take.voiceOffsetSec, bus.voiceInput],
    [take.source, -take.sourceStartSec, bus.sourceInput],
  ]
  const playing: AudioBufferSourceNode[] = []
  for (const [buffer, atSec, input] of clips) {
    if (!buffer) continue
    const clip = clipStart(atSec, buffer.duration, playheadSec, take.durationSec)
    if (!clip) continue
    const node = ctx.createBufferSource()
    node.buffer = buffer
    node.connect(input)
    node.start(ctx.currentTime + clip.delaySec, clip.offsetSec, clip.playSec)
    playing.push(node)
  }
  const duck = analyze(take).duck.subarray(Math.round(playheadSec * CURVE_RATE))
  bus.duck.cancelScheduledValues(0)
  if (bus.ducks() && duck.length > 1) {
    bus.duck.setValueCurveAtTime(duck, ctx.currentTime, (duck.length - 1) / CURVE_RATE)
  }
  return () => {
    bus.duck.cancelScheduledValues(0)
    bus.duck.value = 1
    for (const node of playing.splice(0)) {
      node.stop()
      node.disconnect()
    }
  }
}

function render(take: Take, levels: Levels, options: { limit: boolean; masterGain?: number }): Promise<AudioBuffer> {
  const sampleRate = take.voice.sampleRate
  const ctx = new OfflineAudioContext(2, Math.ceil(take.durationSec * sampleRate), sampleRate)
  playClips(ctx, createMixBus(ctx, take, levels, ctx.destination, options), take, 0)
  return ctx.startRendering()
}

/** Renders the mix once, without limiter, to find the gain that reaches OUTPUT_LUFS. */
export async function measureMasterGain(take: Take, levels: Levels): Promise<number> {
  const mix = await render(take, levels, { limit: false })
  return gainToTarget(measureLoudness(channelsOf(mix), mix.sampleRate), OUTPUT_LUFS, 18)
}

export async function renderMix(take: Take, levels: Levels): Promise<AudioBuffer> {
  return render(take, levels, { limit: true, masterGain: await measureMasterGain(take, levels) })
}

/** Undefined when the blob has no decodable audio (e.g. a silent screen recording). */
export async function decodeOptional(
  ctx: Pick<BaseAudioContext, 'decodeAudioData'>,
  blob: Blob,
): Promise<AudioBuffer | undefined> {
  const data = await blob.arrayBuffer()
  try {
    return await ctx.decodeAudioData(data)
  } catch {
    return undefined
  }
}
