// Runs on the audio thread: copies the voice as raw PCM, so it is not encoded twice.

// Worklet globals, missing from the DOM lib.
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void
declare const currentTime: number
declare const sampleRate: number

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private state: 'idle' | 'recording' | 'done' = 'idle'
  private started = false
  private blocks: Float32Array[] = []
  private frames = 0

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent<'start' | 'stop'>) => {
      if (e.data === 'start') {
        this.state = 'recording'
        return
      }
      this.state = 'done'
      this.flush()
      this.port.postMessage({ type: 'done' })
    }
  }

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0]
    if (this.state === 'recording' && channel) {
      if (!this.started) {
        this.started = true
        this.port.postMessage({ type: 'started', contextTime: currentTime })
      }
      // The engine reuses the input buffer, so keep a copy.
      this.blocks.push(channel.slice())
      this.frames += channel.length
      if (this.frames >= sampleRate / 2) this.flush()
    }
    return this.state !== 'done'
  }

  private flush() {
    if (!this.frames) return
    const chunk = new Float32Array(this.frames)
    let at = 0
    for (const block of this.blocks) {
      chunk.set(block, at)
      at += block.length
    }
    this.blocks = []
    this.frames = 0
    this.port.postMessage({ type: 'chunk', samples: chunk }, [chunk.buffer])
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor)
