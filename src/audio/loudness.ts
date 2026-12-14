// Integrated loudness per ITU-R BS.1770 (K-weighting and gating), for mono or stereo.

const BLOCK_SEC = 0.4
const STEP_SEC = 0.1
const ABSOLUTE_GATE_LUFS = -70
const RELATIVE_GATE_LU = -10
/** Below this a clip holds no usable signal, only noise floor. */
const SILENCE_LUFS = -50

interface Biquad {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

// The two K-weighting stages (high shelf, then high pass), derived for any sample rate.
function kWeighting(sampleRate: number): Biquad[] {
  const shelfK = Math.tan((Math.PI * 1681.974450955533) / sampleRate)
  const shelfQ = 0.7071752369554196
  const high = 10 ** (3.999843853973347 / 20)
  const band = high ** 0.4996667741545416
  const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK

  const passK = Math.tan((Math.PI * 38.13547087602444) / sampleRate)
  const passQ = 0.5003270373238773
  const passA0 = 1 + passK / passQ + passK * passK

  return [
    {
      b0: (high + (band * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
      b1: (2 * (shelfK * shelfK - high)) / shelfA0,
      b2: (high - (band * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
      a1: (2 * (shelfK * shelfK - 1)) / shelfA0,
      a2: (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
    },
    {
      b0: 1,
      b1: -2,
      b2: 1,
      a1: (2 * (passK * passK - 1)) / passA0,
      a2: (1 - passK / passQ + passK * passK) / passA0,
    },
  ]
}

/** Adds the K-weighted energy of `samples` to `energy`, one bin per `binSize` samples. */
function addEnergy(samples: Float32Array, stages: Biquad[], binSize: number, energy: Float64Array) {
  const state = stages.map(() => ({ x1: 0, x2: 0, y1: 0, y2: 0 }))
  for (let i = 0; i < samples.length; i++) {
    let value = samples[i]
    for (let s = 0; s < stages.length; s++) {
      const { b0, b1, b2, a1, a2 } = stages[s]
      const z = state[s]
      const out = b0 * value + b1 * z.x1 + b2 * z.x2 - a1 * z.y1 - a2 * z.y2
      z.x2 = z.x1
      z.x1 = value
      z.y2 = z.y1
      z.y1 = out
      value = out
    }
    energy[Math.floor(i / binSize)] += value * value
  }
}

const toLufs = (meanSquare: number) => -0.691 + 10 * Math.log10(meanSquare)
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length

/** LUFS of the whole clip, or -Infinity when nothing passes the gate. */
export function measureLoudness(channels: Float32Array[], sampleRate: number): number {
  const length = channels[0]?.length ?? 0
  if (!length) return -Infinity
  const step = Math.round(STEP_SEC * sampleRate)
  const energy = new Float64Array(Math.ceil(length / step))
  const stages = kWeighting(sampleRate)
  for (const samples of channels) addEnergy(samples, stages, step, energy)

  // Overlapping blocks of whole steps; a clip shorter than one block is a single block.
  const stepsPerBlock = Math.round(BLOCK_SEC / STEP_SEC)
  const fullSteps = Math.floor(length / step)
  const blocks: number[] = []
  for (let first = 0; first + stepsPerBlock <= fullSteps; first++) {
    let sum = 0
    for (let i = first; i < first + stepsPerBlock; i++) sum += energy[i]
    blocks.push(sum / (stepsPerBlock * step))
  }
  if (!blocks.length) blocks.push(energy.reduce((sum, e) => sum + e, 0) / length)

  const audible = blocks.filter((b) => toLufs(b) > ABSOLUTE_GATE_LUFS)
  if (!audible.length) return -Infinity
  const relativeGate = toLufs(mean(audible)) + RELATIVE_GATE_LU
  return toLufs(mean(audible.filter((b) => toLufs(b) > relativeGate)))
}

/** Linear gain that takes a clip from `measuredLufs` to `targetLufs`; 1 for near-silence. */
export function gainToTarget(measuredLufs: number, targetLufs: number, maxBoostDb: number): number {
  if (measuredLufs < SILENCE_LUFS) return 1
  return 10 ** (Math.min(targetLufs - measuredLufs, maxBoostDb) / 20)
}
