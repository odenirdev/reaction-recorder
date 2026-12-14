// One Web Audio mix graph, used live for the preview and offline for the export,
// so what is heard is what gets saved.

import { createMixLimiter, withoutMakeupGain } from './dynamics'
import { mixGains, type Levels } from './db'
import { clipStart, type Take } from './take'

export interface MixBus {
  voiceGain: GainNode
  sourceGain: GainNode
  setLevels(levels: Levels): void
  dispose(): void
}

/** voice → voiceGain ┐, source → sourceGain ┤ → limiter → makeup trim → destination. */
export function createMixBus(ctx: BaseAudioContext, take: Take, levels: Levels, destination: AudioNode): MixBus {
  const limiter = createMixLimiter(ctx)
  const trim = withoutMakeupGain(ctx, limiter)
  trim.connect(destination)
  const voiceGain = ctx.createGain()
  const sourceGain = ctx.createGain()
  voiceGain.connect(limiter)
  sourceGain.connect(limiter)
  // Set directly: a ramp from unity would be audible at the start of the export.
  const initial = mixGains(levels, take.voicePreGainDb)
  voiceGain.gain.value = initial.voice
  sourceGain.gain.value = initial.source
  return {
    voiceGain,
    sourceGain,
    setLevels(next) {
      const gains = mixGains(next, take.voicePreGainDb)
      voiceGain.gain.setTargetAtTime(gains.voice, ctx.currentTime, 0.015)
      sourceGain.gain.setTargetAtTime(gains.source, ctx.currentTime, 0.015)
    },
    dispose() {
      for (const node of [voiceGain, sourceGain, limiter, trim]) node.disconnect()
    },
  }
}

/** Plays the take's audio from `playheadSec`. Returns a stop function, safe to call twice. */
export function playClips(ctx: BaseAudioContext, bus: MixBus, take: Take, playheadSec: number): () => void {
  const clips: [AudioBuffer | undefined, number, AudioNode][] = [
    [take.voice, take.voiceOffsetSec, bus.voiceGain],
    [take.source, -take.sourceStartSec, bus.sourceGain],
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
  return () => {
    for (const node of playing.splice(0)) {
      node.stop()
      node.disconnect()
    }
  }
}

export function renderMix(take: Take, levels: Levels): Promise<AudioBuffer> {
  const sampleRate = take.voice.sampleRate
  const ctx = new OfflineAudioContext(2, Math.ceil(take.durationSec * sampleRate), sampleRate)
  playClips(ctx, createMixBus(ctx, take, levels, ctx.destination), take, 0)
  return ctx.startRendering()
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
