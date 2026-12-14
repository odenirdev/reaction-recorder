// Lossless mono capture of a Web Audio node, through pcmCapture.worklet.ts.

import workletUrl from './pcmCapture.worklet.ts?worker&url'

export function concatChunks(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

export interface PcmCapture {
  start(): void
  /** Context time of the first captured frame. */
  started: Promise<number>
  /** Mono. Rejects when no audio arrived. */
  stop(): Promise<AudioBuffer>
  /** Drops the node without reading it. */
  dispose(): void
}

type WorkletMessage =
  | { type: 'started'; contextTime: number }
  | { type: 'chunk'; samples: Float32Array }
  | { type: 'done' }

const modules = new WeakMap<AudioContext, Promise<void>>()

function loadWorklet(ctx: AudioContext): Promise<void> {
  let loading = modules.get(ctx)
  if (!loading) {
    loading = ctx.audioWorklet.addModule(workletUrl).catch((e: unknown) => {
      modules.delete(ctx)
      throw e
    })
    modules.set(ctx, loading)
  }
  return loading
}

export async function createPcmCapture(ctx: AudioContext, input: AudioNode): Promise<PcmCapture> {
  await loadWorklet(ctx)
  const node = new AudioWorkletNode(ctx, 'pcm-capture', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 1,
    channelCountMode: 'explicit',
  })
  // A node with no path to the destination may never be processed.
  const silent = ctx.createGain()
  silent.gain.value = 0
  input.connect(node).connect(silent).connect(ctx.destination)

  const chunks: Float32Array[] = []
  let onStarted: (contextTime: number) => void
  let onDone: () => void = () => {}
  const started = new Promise<number>((resolve) => (onStarted = resolve))
  node.port.onmessage = ({ data }: MessageEvent<WorkletMessage>) => {
    if (data.type === 'started') onStarted(data.contextTime)
    else if (data.type === 'chunk') chunks.push(data.samples)
    else onDone()
  }
  const dispose = () => {
    node.port.postMessage('stop')
    node.disconnect()
    silent.disconnect()
  }

  return {
    start: () => node.port.postMessage('start'),
    started,
    async stop() {
      await new Promise<void>((resolve) => {
        onDone = resolve
        node.port.postMessage('stop')
      })
      node.disconnect()
      silent.disconnect()
      const samples = concatChunks(chunks)
      if (!samples.length) throw new Error('No audio arrived from the mic.')
      const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate)
      buffer.getChannelData(0).set(samples)
      return buffer
    },
    dispose,
  }
}
