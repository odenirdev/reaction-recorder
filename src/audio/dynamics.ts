// Web Audio dynamics for the mixer.

// DynamicsCompressorNode always applies automatic makeup gain, (1 / fullRangeGain)^0.6,
// where fullRangeGain is the curve's gain at a 0 dBFS input. Stacked compressors therefore
// keep raising the level on their own.
// Returns a GainNode, fed by `comp`, that cancels the makeup so the node only compresses.
// Approximation: ignores the knee, which only shifts the curve slightly near threshold.
export function withoutMakeupGain(ctx: BaseAudioContext, comp: DynamicsCompressorNode): GainNode {
  const threshold = comp.threshold.value
  const fullRangeGainDb = threshold * (1 - 1 / comp.ratio.value)
  const makeupDb = -0.6 * fullRangeGainDb
  const trim = ctx.createGain()
  trim.gain.value = 10 ** (-makeupDb / 20)
  comp.connect(trim)
  return trim
}

// Gentle voice dynamics: evens out loud and quiet moments without sounding squashed.
// Expects a voice already leveled to VOICE_LUFS, so the threshold means the same on every mic.
export function createVoiceCompressor(ctx: BaseAudioContext): DynamicsCompressorNode {
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -24
  comp.knee.value = 12
  comp.ratio.value = 3
  comp.attack.value = 0.01
  comp.release.value = 0.2
  return comp
}

// Limiter on the final mix. With makeup removed its ceiling is about threshold * (1 - 1/ratio)
// plus 1/ratio of any overshoot, so -2 dB leaves headroom for the AAC encoder (which
// overshoots peaks) and keeps laughs from hitting 0 dBFS.
export function createMixLimiter(ctx: BaseAudioContext): DynamicsCompressorNode {
  const lim = ctx.createDynamicsCompressor()
  lim.threshold.value = -2
  lim.knee.value = 0
  lim.ratio.value = 20
  lim.attack.value = 0.001
  lim.release.value = 0.1
  return lim
}
