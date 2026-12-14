# Post-record Edit Step Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After Stop, land on an edit screen where the user sets voice and video volume (in dB, voice can boost) while hearing a live preview, then saves an export that sounds exactly like the preview — on the iOS app and the web.

**Architecture:** Capture now produces a `Take` (recorded video + voice `AudioBuffer` + optional source `AudioBuffer` + timing) instead of a finished file. One Web Audio mix graph (gains → existing mix limiter) is used live in an `AudioContext` for preview and in an `OfflineAudioContext` for export. iOS exports the rendered mix as WAV through the unchanged `NativeAudio.compose`; the web muxes it with mediabunny.

**Tech Stack:** TypeScript (spike, no React), Web Audio (`AudioWorklet`, `OfflineAudioContext`), Capacitor 7 + Swift plugin, mediabunny 1.66.7, Vitest (jsdom), oxlint.

**Spec:** `docs/superpowers/specs/2026-12-14-post-record-edit-design.md`

**Deviation from spec (approved 2026-12-14):** on the web the processed voice is captured as **lossless PCM via an `AudioWorklet`**, not a second `MediaRecorder` — the spec's MediaRecorder would encode the voice twice and break the anti-goal "no extra lossy step on the voice". The web voice offset comes from the `AudioContext` clock instead of `onstart`.

## Global Constraints

- UI copy is pt-BR, code/comments/test names English. Copy fixed by the spec, verbatim: "Arraste sua câmera para posicionar", "Ganho do mic", "Nível do vídeo", "Brilho da voz", "Diagnóstico ›", "🎙 Voz", "🎬 Vídeo", "Novo vídeo", "Salvar", "Vídeo pronto · Compartilhar".
- Slider ranges: Voz −24…+12 dB (default 0); Vídeo −30…+6 dB (default = sheet's Nível do vídeo); Ganho do mic −12…+12 dB (default 0); Nível do vídeo −30…+6 dB (default −4.5). Bottom of each **edit** slider = mute.
- Mix limiter stays as today: threshold −2 dB, knee 0, ratio 20, attack 1 ms, release 100 ms, makeup cancelled.
- No confirmation dialog anywhere in the flow (Novo vídeo discards the take directly).
- No Swift change to `compose`; the only Swift change is the `level` event.
- Recording always starts at source 0:00; countdown is silent, 1 s per step.
- `src/App.tsx` stays a stub. New testable code lives in `src/` (Vitest only includes `src/**/*.test.{ts,tsx}`); spike-only wiring in `spike/`.
- Exactly two commits: Task 1 (refactor, no behaviour change), and one feature commit after the user reviews the whole change (Task 12). No co-author trailers.
- Done = `npm run lint && npm run typecheck && npm test && npm run build` green, plus the device checks listed in Task 12.

## Review Focus

1. **Cancel the countdown on iOS after `startMic()`** → the native mic stops, the take is not created, Ready shows the live camera again, and the next Record works. (Task 3 test: cancel never fires `onDone`; Task 9 device step.)
2. **Voice boosted to +12 dB over a loud laugh** → export does not clip: limiter in the offline graph, WAV samples clamped. (Task 5 clamp test.)
3. **Source video with no audio track** (silent screen recording) → edit and export work with voice only, Vídeo slider disabled. (Task 6 `decodeOptional` test.)
4. **Voice longer than the video / negative offset** (mic started 3 s early in the countdown, stopped after the recorder) → voice is trimmed at both ends to the take. (Task 4 `clipStart` tests.)
5. **Scrubbing or tapping play/pause fast during preview, double-tapping Salvar** → never two overlapping voice copies; one export at a time. (Task 10 device step; Task 11 disables Salvar and the sliders while saving.)

---

### Task 1: Split `spike/spike.ts` and move dynamics helpers (refactor commit)

No behaviour change. This is its own commit, before any feature work.

**Files:**
- Create: `src/audio/dynamics.ts` — `withoutMakeupGain`, `createVoiceCompressor` (keeps its `TODO(user)`), `createMixLimiter`, moved verbatim except the context parameter type widens to `BaseAudioContext` (so `OfflineAudioContext` works later).
- Create: `spike/screen.ts` — `$`, `ScreenState`, `setState`, `log`, error dialog (`describeError`, `showReport`, `showError`, global error listeners).
- Create: `spike/compositor.ts` — canvas, `media`/`camera` elements, bubble position, drag handlers, `draw()`.
- Create: `spike/capture.ts` — web start (current `startBtn` handler body as `startWeb()`), `prepareNative`, `checkGate`, `composeTake`, `startNative`, native listeners.
- Modify: `spike/spike.ts` — becomes the entry: wires buttons, file input, sheet, `showResult`.

**Interfaces:**
- Produces: `withoutMakeupGain(ctx: BaseAudioContext, comp: DynamicsCompressorNode): GainNode`, `createVoiceCompressor(ctx: BaseAudioContext): DynamicsCompressorNode`, `createMixLimiter(ctx: BaseAudioContext): DynamicsCompressorNode` from `src/audio/dynamics.ts`. The spike module names above are what later tasks edit.

- [ ] **Step 1:** Move the code into the files above; no logic edits. Shared mutable state (`recorder`, `audioCtx`, `startedAt`) lives in the module that writes it and is exported read-only via getters where another module reads it.
- [ ] **Step 2: Verify** — `npm run lint && npm run typecheck && npm test && npm run build` → all green.
- [ ] **Step 3: Smoke test** — `npm run dev`, open `https://localhost:5173/spike/` in desktop Chrome: choose a video, drag the bubble, record 5 s, stop; result plays with voice and source audio, as before.
- [ ] **Step 4: Commit**

```bash
git add src/audio/dynamics.ts spike/
git commit -m "Split the spike into screen, compositor and capture modules

Moves the compressor/limiter helpers to src/audio so the upcoming
mixer can reuse them. No behaviour change."
```

---

### Task 2: dB, slider and meter helpers

**Files:**
- Create: `src/audio/db.ts`
- Test: `src/audio/db.test.ts`

**Interfaces:**
- Produces:
  - `interface SliderRange { min: number; max: number; default: number }`
  - `VOICE_RANGE`, `VIDEO_RANGE`, `MIC_GAIN_RANGE`, `VIDEO_LEVEL_RANGE: SliderRange` (values from Global Constraints)
  - `dbToGain(db: number): number` — `10 ** (db / 20)`
  - `sliderDbToGain(db: number, range: SliderRange): number` — **written by the user** (`TODO(user)` stub): 0 at or below `range.min`, otherwise `dbToGain(db)`, with an optional snap to exactly 1 within <1 dB of 0.
  - `interface Levels { voiceDb: number; videoDb: number }`
  - `mixGains(levels: Levels, voicePreGainDb: number): { voice: number; source: number }` — voice = `dbToGain(voicePreGainDb) * sliderDbToGain(voiceDb, VOICE_RANGE)`, source = `sliderDbToGain(videoDb, VIDEO_RANGE)`.
  - `formatDb(db: number, muteAt?: number): string` — pt-BR: `"0 dB"`, `"+3 dB"`, `"−4,5 dB"` (U+2212 minus, comma decimal, one decimal only when fractional); `"Mudo"` when `muteAt` is given and `db <= muteAt`.
  - `rms(samples: Float32Array): number`
  - `meterFill(rmsLinear: number): number` — maps −60…0 dBFS linearly to 0…1, clamped.

- [ ] **Step 1: Write the failing tests** (`describe('db helpers')`):
  - `dbToGain(0) === 1`; `dbToGain(-6)` ≈ 0.501; `dbToGain(12)` ≈ 3.981.
  - `sliderDbToGain(-24, VOICE_RANGE) === 0`; `sliderDbToGain(-30, VIDEO_RANGE) === 0`; `sliderDbToGain(0, VOICE_RANGE) === 1`; `sliderDbToGain(6, VOICE_RANGE)` ≈ 1.995; `sliderDbToGain(-12, VOICE_RANGE)` ≈ 0.251.
  - `mixGains({ voiceDb: 6, videoDb: -30 }, 6)` → voice ≈ 3.981, source 0.
  - `formatDb(0) === '0 dB'`, `formatDb(3) === '+3 dB'`, `formatDb(-4.5) === '−4,5 dB'`, `formatDb(-24, -24) === 'Mudo'`, `formatDb(-23.5, -24) === '−23,5 dB'`.
  - `rms(new Float32Array([0.5, -0.5])) === 0.5`; `rms(new Float32Array(0)) === 0`.
  - `meterFill(1) === 1`; `meterFill(0.001) === 0` (−60 dBFS); `meterFill(0) === 0`; `meterFill(10 ** (-30 / 20))` ≈ 0.5.
- [ ] **Step 2: Run** `npx vitest run src/audio/db.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** everything except `sliderDbToGain`, which gets a `TODO(user)` stub returning `dbToGain(db)`. Hand it to the user with the trade-off: snap zone width (none vs. ±0.5 dB) and whether mute is `<= min` or `< min + step`.
- [ ] **Step 4: Run** `npx vitest run src/audio/db.test.ts` → PASS once the user's `sliderDbToGain` lands.

---

### Task 3: Countdown

**Files:**
- Create: `src/countdown.ts`
- Test: `src/countdown.test.ts`

**Interfaces:**
- Produces: `startCountdown(opts: { from: number; onTick: (n: number) => void; onDone: () => void }): { cancel(): void }` — `onTick(from)` synchronously, then `onTick(from - 1)` … `onTick(1)` each 1000 ms, `onDone()` 1000 ms after `onTick(1)`. Uses `setTimeout` chains.

- [ ] **Step 1: Write the failing tests** with `vi.useFakeTimers()`:
  - `ticks 3, 2, 1 one second apart`: after start → ticks `[3]`; +1000 → `[3, 2]`; +1000 → `[3, 2, 1]`; `onDone` not called yet.
  - `fires onDone once at 3 s`: advance 3000 → `onDone` called 1×; advance 5000 more → still 1×, no extra ticks.
  - `cancel stops ticks and onDone`: advance 1500, `cancel()`, advance 5000 → ticks `[3, 2]`, `onDone` 0×.
  - `cancel after done is a no-op`: advance 3000, `cancel()` → no throw, `onDone` 1×.
- [ ] **Step 2: Run** `npx vitest run src/countdown.test.ts` → FAIL.
- [ ] **Step 3: Implement** `startCountdown`.
- [ ] **Step 4: Run** → PASS.

---

### Task 4: Take model, timeline and offset math

**Files:**
- Create: `src/audio/take.ts`
- Test: `src/audio/take.test.ts`

**Interfaces:**
- Produces:
  - ```ts
    interface Take {
      video: Blob            // recorded canvas, video only
      voice: AudioBuffer
      source?: AudioBuffer   // undefined when the source has no audio
      voiceOffsetSec: number // voice start on the take timeline; negative trims its head
      sourceStartSec: number // source time at take time 0
      durationSec: number    // take length (recorder start → stop)
      voicePreGainDb: number // iOS: Ganho do mic; web: 0 (already applied live)
    }
    ```
  - `clipStart(atSec: number, clipDurationSec: number, playheadSec: number, endSec: number): { delaySec: number; offsetSec: number; playSec: number } | null` — a clip placed at `atSec` on the timeline (may be negative), played from `playheadSec`, cut at `endSec`. `delaySec` = wait before starting, `offsetSec` = position inside the clip, `playSec` = how long to play. `null` when nothing of the clip is left before `endSec`. Voice uses `atSec = voiceOffsetSec`; source uses `atSec = -sourceStartSec`.
  - `contextToPerfMs(contextTime: number, stamp: { contextTime: number; performanceTime: number }): number` — converts an `AudioContext` time to `performance.now()` ms using `ctx.getOutputTimestamp()`.
  - `recorderOffsetSec(videoStartedPerfMs: number, voiceStartedPerfMs: number): number` — `(voice − video) / 1000`.

- [ ] **Step 1: Write the failing tests:**
  - `clipStart(2, 10, 0, 30)` → `{ delaySec: 2, offsetSec: 0, playSec: 10 }` (clip later on timeline).
  - `clipStart(2, 10, 5, 30)` → `{ delaySec: 0, offsetSec: 3, playSec: 7 }`.
  - `clipStart(-3, 40, 0, 30)` → `{ delaySec: 0, offsetSec: 3, playSec: 30 }` (head trimmed, tail cut at end).
  - `clipStart(2, 10, 12, 30)` → `null` (clip over); `clipStart(0, 10, 30, 30)` → `null` (at end).
  - `clipStart(-1.5, 100, 0, 20)` (source started at 1.5 s) → `{ delaySec: 0, offsetSec: 1.5, playSec: 20 }`.
  - `contextToPerfMs(10.5, { contextTime: 10, performanceTime: 5000 }) === 5500`.
  - `recorderOffsetSec(1000, 1250)` ≈ 0.25; `recorderOffsetSec(1250, 1000)` ≈ −0.25.
- [ ] **Step 2: Run** `npx vitest run src/audio/take.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

---

### Task 5: WAV encoder

**Files:**
- Create: `src/audio/wav.ts`
- Test: `src/audio/wav.test.ts`

**Interfaces:**
- Produces: `type PcmSource = Pick<AudioBuffer, 'numberOfChannels' | 'sampleRate' | 'length' | 'getChannelData'>` and `encodeWav(pcm: PcmSource): Blob` — 16-bit little-endian PCM, interleaved, `type: 'audio/wav'`, 44-byte RIFF header. Sample → `Math.round(clamp(s, -1, 1) * (s < 0 ? 0x8000 : 0x7fff))`.

- [ ] **Step 1: Write the failing tests** (fake `PcmSource` objects, no `AudioBuffer` in jsdom; read back with `DataView` over `await blob.arrayBuffer()`):
  - `writes a RIFF/WAVE header`: 2 ch, 48000 Hz, 3 frames → `size === 44 + 12`; ASCII `RIFF` @0, `WAVE` @8, `fmt ` @12, `data` @36; uint32 @4 = 36 + 12; uint16 @20 = 1 (PCM); uint16 @22 = 2; uint32 @24 = 48000; uint32 @28 = 192000; uint16 @32 = 4; uint16 @34 = 16; uint32 @40 = 12.
  - `interleaves channels`: L = [1, 0], R = [−1, 0.5] → int16 at 44.. = [32767, −32768, 0, 16384] (0.5 × 32767 rounds to 16384).
  - `clamps out-of-range samples` (Review Focus 2): L = [1.8, −2.5] mono → [32767, −32768].
- [ ] **Step 2: Run** `npx vitest run src/audio/wav.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

---

### Task 6: Mixer (preview graph, offline render, decoding)

**Files:**
- Create: `src/audio/mix.ts`
- Test: `src/audio/mix.test.ts` (only `decodeOptional`; graphs are checked on device)

**Interfaces:**
- Consumes: `createMixLimiter`, `withoutMakeupGain` (Task 1); `mixGains`, `Levels` (Task 2); `Take`, `clipStart` (Task 4).
- Produces:
  - `interface MixBus { voiceGain: GainNode; sourceGain: GainNode; setLevels(levels: Levels): void }`
  - `createMixBus(ctx: BaseAudioContext, take: Take, levels: Levels, destination: AudioNode): MixBus` — voice → voiceGain ┐, source → sourceGain ┤ → limiter → makeup trim → `destination`. `setLevels` applies `mixGains(levels, take.voicePreGainDb)` with `setTargetAtTime(gain, ctx.currentTime, 0.015)` (no zipper noise).
  - `playClips(ctx: BaseAudioContext, bus: MixBus, take: Take, playheadSec: number): () => void` — creates one `AudioBufferSourceNode` per present buffer, scheduled with `clipStart(…, take.durationSec)` at `ctx.currentTime + delaySec`; returns a stop function that stops and disconnects them (safe to call twice).
  - `renderMix(take: Take, levels: Levels): Promise<AudioBuffer>` — `new OfflineAudioContext(2, Math.ceil(take.durationSec * sr), sr)` with `sr = take.voice.sampleRate`, `createMixBus` + `playClips(…, 0)`, `startRendering()`.
  - `decodeOptional(ctx: Pick<BaseAudioContext, 'decodeAudioData'>, blob: Blob): Promise<AudioBuffer | undefined>` — `undefined` when decoding rejects (source without audio).

- [ ] **Step 1: Write the failing tests** for `decodeOptional` with a fake ctx:
  - resolves the buffer when `decodeAudioData` resolves.
  - resolves `undefined` when `decodeAudioData` rejects with `EncodingError` (Review Focus 3).
- [ ] **Step 2: Run** `npx vitest run src/audio/mix.test.ts` → FAIL.
- [ ] **Step 3: Implement** `mix.ts`.
- [ ] **Step 4: Run** → PASS; `npm run typecheck` green.

---

### Task 7: Lossless web voice capture (AudioWorklet)

**Files:**
- Create: `src/audio/pcmCapture.worklet.ts` — `registerProcessor('pcm-capture', …)`: on port message `'start'` begins copying input channel 0 each `process()`; posts `{ type: 'started', contextTime: currentTime }` on its first captured block; batches ~0.5 s of frames per `postMessage` (transfer the buffer); on `'stop'` flushes and posts `{ type: 'done' }`. Declares the worklet globals it uses (`AudioWorkletProcessor`, `registerProcessor`, `currentTime`) locally, since the DOM lib lacks them.
- Create: `src/audio/pcmCapture.ts`
- Test: `src/audio/pcmCapture.test.ts`

**Interfaces:**
- Produces:
  - `concatChunks(chunks: Float32Array[]): Float32Array`
  - `interface PcmCapture { start(): void; started: Promise<number> /* context time of first frame */; stop(): Promise<AudioBuffer> /* mono */ }`
  - `createPcmCapture(ctx: AudioContext, input: AudioNode): Promise<PcmCapture>` — loads the worklet with `import workletUrl from './pcmCapture.worklet.ts?worker&url'` and `ctx.audioWorklet.addModule(workletUrl)` (once per context); node options `{ numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' }`; node → gain 0 → `ctx.destination` so it is always pulled.

- [ ] **Step 1: Write the failing tests** for `concatChunks`: `[[1,2],[3],[]]` → `[1,2,3]`; `[]` → length 0.
- [ ] **Step 2: Run** `npx vitest run src/audio/pcmCapture.test.ts` → FAIL.
- [ ] **Step 3: Implement** the worklet and the client.
- [ ] **Step 4: Run** tests → PASS; `npm run build` → `dist/` contains a separate worklet asset (check `ls dist/assets | grep -i worklet`). If Vite does not emit it as a classic-loadable module, report it before working around it.

---

### Task 8: Native voice level event

**Files:**
- Modify: `ios/App/App/NativeAudioPlugin.swift` — in the tap closure (`makeTake`, line ~279), compute RMS of channel 0 (`buffer.floatChannelData`) and `notifyListeners("level", data: ["rms": rms])` at most every 1/15 s (compare `time.hostTime` via `AVAudioTime.seconds(forHostTime:)` against the last emit). Compute on the tap thread; no writes to `take` from there.
- Modify: `src/native/nativeAudio.ts` — add overload `addListener(event: 'level', fn: (e: { rms: number }) => void): Promise<PluginListenerHandle>` (linear RMS, 0…1).

- [ ] **Step 1: Implement** both changes.
- [ ] **Step 2: Verify** — `npm run typecheck` green; build the iOS app in Xcode (see memory: Xcode on the external drive, Capacitor 7 / Node 20) with no warnings in `NativeAudioPlugin.swift`.

---

### Task 9: Ready with live camera, countdown, capture → `Take`

**Files:**
- Modify: `spike/index.html` — `ScreenState` CSS for `'countdown'`; `#countdown` overlay (big numeral over a dimmed stage, `aria-live="assertive"`); `#dragHint` chip "Arraste sua câmera para posicionar"; `#routeHint` chip (headphones hint) shown when the native route is `speaker`; `#meter` bar above `#stop`.
- Modify: `spike/screen.ts` — `ScreenState = 'empty' | 'ready' | 'countdown' | 'recording' | 'edit'`.
- Modify: `spike/compositor.ts` — the placeholder branch is now only for "camera not open yet"; hide `#dragHint` on first `pointerdown` that grabs the bubble.
- Modify: `spike/capture.ts`
- Modify: `spike/spike.ts`

**Interfaces:**
- Consumes: `startCountdown` (Task 3); `Take`, `recorderOffsetSec`, `contextToPerfMs` (Task 4); `createPcmCapture` (Task 7); `decodeOptional` (Task 6); `rms`, `meterFill`, `dbToGain` (Task 2); `NativeAudio` `level` (Task 8); `micOffsetSec` (existing).
- Produces (in `spike/capture.ts`):
  - `openCamera(): Promise<void>` / `releaseCamera(): void` — video-only `getUserMedia({ video: { facingMode: 'user' }, audio: false })` into the existing `camera` element.
  - `armRecording(micGainDb: number): Promise<void>` — called synchronously in the Record tap. Web: `audioCtx.resume()`, `getUserMedia({ audio: true })`, build the voice chain lowCut → presence → voiceComp → micGain(`dbToGain(micGainDb)`) → analyser + PCM capture (no route to the speaker, no mix bus); source element → `ctx.destination` at full volume. iOS: `checkGate('camera open')` then `NativeAudio.startMic()`.
  - `disarmRecording(): Promise<void>` — countdown cancelled: web stops mic tracks and drops the PCM node; iOS `NativeAudio.stopMic()` and ignores the file.
  - `beginRecording(): Promise<void>` — at countdown 0: `media.currentTime = 0`, `await media.play()`, start the video-only `MediaRecorder` on `canvas.captureStream(30)` (first supported of `video/mp4;codecs=avc1.42E01E`, `video/mp4`, `video/webm;codecs=vp9`, `video/webm;codecs=vp8`, `video/webm`), web `pcm.start()`.
  - `finishRecording(): Promise<Take>` — stops everything, sets `durationSec` from recorder `onstart`→`onstop` `performance.now()`. Web: `voice = await pcm.stop()`, `voiceOffsetSec = recorderOffsetSec(videoStartPerfMs, contextToPerfMs(await pcm.started, ctx.getOutputTimestamp()))`, `voicePreGainDb = 0`. iOS: `stopMic()` → `fetch(Capacitor.convertFileSrc(path))` → `decodeAudioData`, `voiceOffsetSec = micOffsetSec(micStartedAtMs, videoStartedAtMs)`, `voicePreGainDb = micGainDb`. Both: `source = await decodeOptional(ctx, file)` (cached per `File`), `sourceStartSec` from `media.currentTime` at recorder `onstart`. Interruption path keeps today's behaviour: show the error and return to Ready.
  - `onVoiceLevel(fn: (fill: number) => void): void` — web: analyser `getFloatTimeDomainData` → `meterFill(rms(…))` per animation frame while recording; iOS: `level` event → `meterFill(rms)`.

Flow in `spike/spike.ts`: video chosen → `openCamera()` (iOS after `prepareNative()`) → `ready`. Record tap in `ready` → `armRecording` + `startCountdown({ from: 3 })` → `countdown`; Record tap in `countdown` → `cancel()` + `disarmRecording()` → `ready`. `onDone` → `beginRecording()` → `recording`. Stop / source `ended` → `finishRecording()` → `releaseCamera()` → `openEdit(take)` (Task 10). The iOS `compose()` call on stop is removed.

- [ ] **Step 1: Implement** the markup, state and capture functions above.
- [ ] **Step 2: Verify** — `npm run lint && npm run typecheck && npm test` green.
- [ ] **Step 3: Device check (web, desktop Chrome)** — camera is live in the bubble at Ready; drag hint hides after first drag; Record shows 3‑2‑1, source starts at 0:00 when it hits 0; cancel mid-countdown returns to Ready with the camera live, then a full take works; meter moves with the voice. Log `voiceOffsetSec` and `durationSec` (expect offset within ±50 ms of 0).
- [ ] **Step 4: Device check (iOS app)** — same as Step 3, plus: gate log shows `ok` at "camera open"; headphones chip shows on speaker only; cancel during countdown → `stopMic` resolves, next Record works (Review Focus 1); logged `voiceOffsetSec` ≈ −3 s.

---

### Task 10: Edit screen with live preview; sheet changes

**Files:**
- Modify: `spike/index.html`
- Create: `spike/edit.ts`
- Modify: `spike/spike.ts`, `spike/screen.ts` (remove the Result screen: `#result`, `#again`, `#download`, `showResult`)

**Layout (screen A, validated in the spec's visual companion).** Keep the existing tokens (`--night`, `--sheet`, `--line`, `--muted`, `--glass`); no new palette. The recorded video fills the top, letterboxed like the stage; a play/pause button and a scrub bar with elapsed/total time sit on its bottom edge. The bottom panel reuses the sheet surface (`--sheet`, top-rounded) and holds two full-width sliders, label left and dB readout right, then the action row: "Novo vídeo" as a quiet text button on the left, "Salvar" as the single filled white pill on the right. Respect `--safe-bottom`.

```
┌───────────────────────────┐
│                           │
│     recorded video        │
│                           │
│ ▶  ━━━━━━●──────  0:12/0:47│
├───────────────────────────┤
│ 🎙 Voz            +3 dB   │
│ ━━━━━━━━━━━●━━━━━━━━━━━━━ │
│ 🎬 Vídeo        −4,5 dB   │
│ ━━━━━━━━●━━━━━━━━━━━━━━━━ │
│ Novo vídeo        [Salvar]│
└───────────────────────────┘
```

**Interfaces:**
- Consumes: `Take` (Task 4); `createMixBus`, `playClips` (Task 6); `VOICE_RANGE`, `VIDEO_RANGE`, `formatDb`, `Levels` (Task 2).
- Produces (in `spike/edit.ts`):
  - `openEdit(take: Take, initialVideoDb: number): void` — video element `muted`, `playsInline`, `src = URL.createObjectURL(take.video)`; mix bus on the shared `AudioContext` into `ctx.destination`; Vídeo slider `disabled` when `take.source` is undefined.
  - `currentLevels(): Levels`
  - `closeEdit(): void` — pauses, stops clips, disconnects the bus, revokes the object URL.
- Preview rule: on `play` and on `seeked` while playing → call the previous stop function first, then `playClips(ctx, bus, take, video.currentTime)`; on `pause`/`ended` → stop. Slider `input` → `bus.setLevels(currentLevels())` and the readout via `formatDb(value, range.min)`.
- "Novo vídeo" → `closeEdit()`, `openCamera()`, `setState('ready')` (same source video, no dialog).

**Sheet** (`#sheet`): replace "Volume do mic"/"Volume do vídeo" with "Ganho do mic" (`#micGain`, −12…12, step 0.5, value 0) and "Nível do vídeo" (`#videoLevel`, −30…6, step 0.5, value −4.5), each with a `<datalist>` tick at 0 and the readout via `formatDb`; "Brilho da voz" unchanged; replace `<details id="logBox">` with a `#diagnostics` button "Diagnóstico ›" that calls `showReport('Diagnóstico', '', [])` with the log.

- [ ] **Step 1: Implement** markup, CSS and `edit.ts`.
- [ ] **Step 2: Verify** — `npm run lint && npm run typecheck && npm test` green.
- [ ] **Step 3: Device check (web and iOS)** — preview voice lines up with the lips at start, middle and end; moving Voz to +12 is louder without audible clipping; Voz/Vídeo at the bottom read "Mudo" and are silent; scrubbing 10× fast while playing and tapping play/pause fast never produces a doubled voice (Review Focus 5); a silent source disables Vídeo (Review Focus 3); "Novo vídeo" returns to Ready with the camera live and the same source.

---

### Task 11: Export and save

**Files:**
- Create: `src/audio/exportWeb.ts`
- Create: `src/native/exportNative.ts`
- Modify: `src/native/cacheFile.ts` — `writeToCache(blob, path, onProgress?: (fraction: number) => void)`; called after each chunk.
- Modify: `spike/edit.ts`, `spike/index.html` (`#toast`)
- Test: `src/native/cacheFile.test.ts` (new)

**Interfaces:**
- Consumes: `renderMix` (Task 6), `encodeWav` (Task 5), `writeToCache`/`clearCache`, `NativeAudio.compose`.
- Produces:
  - `exportWeb(take: Take, mix: AudioBuffer, onProgress: (f: number) => void): Promise<Blob>` — mediabunny: `Input({ source: new BlobSource(take.video), formats: ALL_FORMATS })`; output `Mp4OutputFormat` + codec `'aac'` when `take.video.type` contains `mp4`, else `WebMOutputFormat` + `'opus'`; `BufferTarget`. Before anything, `if (!(await canEncodeAudio(codec))) throw new Error(\`Este navegador não consegue codificar áudio ${codec.toUpperCase()}.\`)`. `Conversion.init({ input, output, audio: { discard: true }, composable: true })`, `AudioBufferSource({ codec, quality: new Quality({ bitrate: 192e3 }) })` added with `output.addAudioTrack`, `output.start()`, then `Promise.all([conversion.execute(), source.add(mix).then(() => source.close())])`, `output.finalize()`. Progress from `conversion.onProgress`.
  - `exportNative(take: Take, mix: AudioBuffer, onProgress: (f: number) => void): Promise<{ path: string; uri: string }>` — `clearCache('take')`, write `take/video.(mp4|webm)` and `take/mix.wav` (`encodeWav(mix)`) with `writeToCache` (progress 0…0.8 across both by bytes), then `NativeAudio.compose({ videoPath, micPath: wavUri, micOffsetSec: 0, micVolume: 1, sourceVolume: 0 })` with no `sourcePath` (0.8 → 1 on resolve).
- Save flow in `edit.ts`: "Salvar" → disable Salvar, both sliders and "Novo vídeo"; pause preview; `levels = currentLevels()` (snapshot); label "Salvando… NN%"; `renderMix(take, levels)` → platform export → share (iOS: `Share.share({ files: [uri] })`; web: anchor download `reacao.mp4`/`reacao.webm`) → re-enable, show `#toast` "Vídeo pronto · Compartilhar" where "Compartilhar" repeats the share/download of the same file. Stay on Edit. On error: re-enable, `showError(err, 'save')`.

- [ ] **Step 1: Write the failing test** in `src/native/cacheFile.test.ts` — mock `@capacitor/filesystem` (`vi.mock`), write a 7 MiB blob: `onProgress` called with values increasing to exactly 1, `appendFile` called 2× (3 MiB chunks).
- [ ] **Step 2: Run** `npx vitest run src/native/cacheFile.test.ts` → FAIL.
- [ ] **Step 3: Implement** the progress callback, then `exportWeb`, `exportNative` and the save flow.
- [ ] **Step 4: Run** → PASS; `npm run lint && npm run typecheck && npm test && npm run build` green.
- [ ] **Step 5: Device check** — web (desktop Chrome, then iPhone Safari): saved file plays, its mix matches what the preview played at the same levels (A/B by ear at Voz +6 / Vídeo −12); double-tapping Salvar starts one export (Review Focus 5); if AAC is unavailable the error names the codec. iOS app: share sheet opens with "Salvar vídeo"; saved video in Photos has voice in sync; note the export time for a ~1 min and a ~5 min take.

---

### Task 12: Device QA, results, single feature commit

**Files:**
- Modify: `docs/spike-results.md` — one line per "Risks to verify on device" item from the spec, plus the AudioWorklet capture on iPhone Safari: result and the measured number (decode time, WAV write time, export time).

- [ ] **Step 1: Run** `npm run lint && npm run typecheck && npm test && npm run build` → all green; paste the summary lines.
- [ ] **Step 2: Record** the device results above. Anything not checked on a device is listed as "not verified".
- [ ] **Step 3: Hand the full diff to the user for review.** Do not commit before they approve.
- [ ] **Step 4: Commit** (after approval)

```bash
git add src/ spike/ ios/App/App/NativeAudioPlugin.swift docs/spike-results.md package.json package-lock.json docs/superpowers/
git commit -m "Add a post-record edit step with live voice/video mix

Recording now yields a take (video, voice, source audio, timing) and
opens an edit screen where voice and video volume are set in dB while
the preview plays. The same Web Audio graph renders the export, so what
is heard is what is saved: iOS passes the rendered mix to compose() as
WAV, the web muxes it with mediabunny. Adds a live camera at Ready, a
3-2-1 countdown, a voice level meter, and lossless web voice capture
via an AudioWorklet. Replaces the result screen."
```
