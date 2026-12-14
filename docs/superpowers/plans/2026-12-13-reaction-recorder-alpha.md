# Reaction Recorder Alpha Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A PWA where the user picks a video or image, records a front-camera + mic reaction in a draggable shaped container over it, and saves/shares one composited video — all on-device.

**Architecture:** Every frame is drawn to one `<canvas>` (media full-frame + mirrored camera clipped to the chosen shape + white ring). That same canvas *is* the on-screen preview (scaled with CSS), so preview and output cannot diverge; an invisible pointer target over the canvas handles dragging. `canvas.captureStream(30)` + a Web Audio mix (media audio + mic) feed `MediaRecorder`. Pure logic (geometry, shape tracing, mime choice, recording state machine, share fallback) lives in small, unit-tested modules; browser-API glue is thin and verified on real devices.

**Tech Stack:** Vite + TypeScript + React, Vitest + @testing-library/react + jsdom, ESLint (Vite template config), @vitejs/plugin-basic-ssl (HTTPS on LAN for phone testing).

**Spec:** `docs/superpowers/specs/2026-12-13-reaction-recorder-alpha-design.md`
**Approved mockup:** `.superpowers/brainstorm/11377-1797202101/content/reaction-shapes.html` (shape cards + "Antes de gravar" / "Gravando" screens). Visual values below are copied from it.

## Global Constraints

- No server in the output path: picking, compositing, recording, saving all happen in the browser.
- Nothing that blocks wrapping in Capacitor later: no service-worker-only features in the core flow, no absolute URLs, relative `base: './'` in Vite.
- Targets: iOS Safari (real iPhone) and Android Chrome. Camera/mic need HTTPS; dev server runs `vite --host` with `@vitejs/plugin-basic-ssl`.
- Shapes: `circle` (default), `square` (rounded), `portrait` (3:4, height = width × 4/3).
- Container width = `CONTAINER_WIDTH_RATIO = 0.28` × media width, fixed (no pinch-resize). Corner radius for `square`/`portrait` = 0.22 × container width (mockup: 22px on 96px, 20px on 88px).
- Position stored normalized 0–1 (top-left of container, fraction of media width/height), always clamped inside media. Dragging during recording is allowed and captured.
- Shape cannot change while recording; shape picker is hidden while recording.
- Output: source aspect ratio, long side ≤ 1080 px (never upscale), both dimensions even, 30 fps. Mime: first supported of `video/mp4;codecs=avc1.42E01E,mp4a.40.2`, `video/mp4`, `video/webm;codecs=vp9,opus`, `video/webm;codecs=vp8,opus`, `video/webm`.
- Camera mirrored in preview and output.
- Video source: playback, camera and mic start together; recording auto-stops at video end or on tap. Image source: stops only on tap.
- Save/share: Web Share API with a `File` when `navigator.canShare({ files })` is true, else download link.
- Mockup visuals: ink `#26213A`, tally red `#FF3B3B`; camera container has a 3px white ring + `0 8px 22px rgba(0,0,0,.45)` shadow; shape picker is a pill (`rgba(20,18,37,.55)`, `backdrop-filter: blur(8px)`, 6px padding) of three 34px round buttons, selected = white fill with ink icon border; record button 62px with 4px white ring and 46px red inner disc, centered at the bottom, picker directly above it (10px gap). While recording: only a red pill timer at top center (`● 0:12`, white 13px/600) and the stop button (same ring; inner becomes a 24px red rounded square, radius 6 — builder's call, the mockup leaves the inner shape unchanged).
- UI copy in pt-BR; code, identifiers and tests in English.
- Commits: no per-task commits. The executor stops after the last task, the user reviews, then one single commit (no co-author trailer). `git init` happens in Task 1.
- Done = `npm run lint`, `npm run typecheck`, `npm test` all green, plus the manual device checks each task lists. Report anything not checked on a real device.

## Review Focus

1. **Mic captures the media audio playing from the speaker** (echo/doubled sound): mic must be requested with `echoCancellation: true` and the mic node must never be connected to the speakers — test in Task 6.
2. **Recording a second time with the same video element**: `createMediaElementSource` throws `InvalidStateError` on the second call; the source node must be created once per element and reused, with one shared `AudioContext` — test in Task 6.
3. **Stop tapped at the same moment the video ends, or double-tapped**: recorder must finish exactly once and produce one result — test in Task 6.
4. **App backgrounded / screen locked mid-recording** (iOS suspends the camera): recording must finalize with what it has instead of hanging — test in Task 6.
5. **Extreme aspect ratios** (very wide video with portrait shape, where 0.28 × width × 4/3 > media height): container must shrink to fit and stay inside media — test in Task 2.

---

### Task 1: Scaffold + iOS spike (gate)

The spec makes this the first step: prove canvas capture + audio mix + mp4 output on a real iPhone before building anything else. The spike is throwaway; the scaffold stays.

**Files:**
- Create: Vite React-TS project at repo root (`package.json`, `vite.config.ts`, `tsconfig*.json`, `eslint.config.js`, `index.html`, `src/main.tsx`, `src/App.tsx` placeholder)
- Create: `vitest.config.ts` (jsdom, `src/test/setup.ts` importing `@testing-library/jest-dom/vitest`)
- Create: `spike/index.html`, `spike/spike.ts`
- Create: `docs/spike-results.md`
- Create: `.gitignore` (Vite default + `.superpowers/`)

**Interfaces:**
- Produces: npm scripts `dev` (`vite --host`), `build`, `lint`, `typecheck` (`tsc -b --noEmit`), `test` (`vitest run`). `vite.config.ts` with `base: './'`, `plugins: [react(), basicSsl()]`, and `build.rollupOptions.input` including `spike/index.html`.

**New dependencies (flag to user before install):** `@vitejs/plugin-basic-ssl` (alt: mkcert certs or an ngrok tunnel), `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`. Everything else is the Vite `react-ts` template.

- [ ] **Step 1:** `npm create vite@latest . -- --template react-ts`, install the deps above, `git init`. Add the scripts and configs listed.
- [ ] **Step 2:** Add a trivial `src/App.test.tsx` (`renders without crashing`). Run `npm run lint && npm run typecheck && npm test` → all green.
- [ ] **Step 3: Write the spike** (`spike/spike.ts`, no React): a file input (video), a "Start" button and a "Stop" button. On Start (inside the tap handler): create/resume one `AudioContext`; `getUserMedia({ video: { facingMode: 'user' }, audio: { echoCancellation: true } })`; route video element → `MediaStreamDestination` + `ctx.destination`, mic → `MediaStreamDestination` only; draw video + mirrored circular-clipped camera to a canvas each `requestAnimationFrame`; record `new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()])` with the first supported mime from Global Constraints. On Stop: show the result in a `<video controls playsinline>`, print mime, blob size, duration, and offer a download link.
- [ ] **Step 4: Run on a real iPhone** (Safari, same Wi-Fi, `https://<lan-ip>:5173/spike/`, accept the self-signed cert). Record ~15 s with a screen recording from the gallery.
- [ ] **Step 5: Record results** in `docs/spike-results.md`, one line each: iOS version; chosen mime; result plays in Safari; result plays after save to Photos; video frames move (not frozen) for the whole duration; media audio audible; mic audible; no echo/doubling; A/V in sync (clap test); same checks on Android Chrome.
- [ ] **Step 6: Gate.** If any iPhone line fails, stop and bring the results to the user before Task 2. Known fallbacks to propose, not implement: draw loop via `requestVideoFrameCallback`, `captureStream()` without fps + `track.requestFrame()`, recording audio separately.

---

### Task 2: Layout geometry

**Files:**
- Create: `src/core/geometry.ts`
- Test: `src/core/geometry.test.ts`

**Interfaces:**
- Produces:
  - `type Shape = 'circle' | 'square' | 'portrait'`
  - `type NormPoint = { x: number; y: number }` (top-left, fractions of media size)
  - `type Rect = { x: number; y: number; w: number; h: number }` (px)
  - `const CONTAINER_WIDTH_RATIO = 0.28`, `const DEFAULT_POSITION: NormPoint = { x: 0.06, y: 0.08 }` (mockup: top-left, small margin)
  - `outputSize(srcW: number, srcH: number, maxLong = 1080): { width: number; height: number }`
  - `containerSize(shape: Shape, mediaW: number, mediaH: number): { w: number; h: number }`
  - `clampPosition(pos: NormPoint, shape: Shape, mediaW: number, mediaH: number): NormPoint`
  - `containerRect(shape: Shape, pos: NormPoint, mediaW: number, mediaH: number): Rect` (clamped)
  - `moveBy(pos: NormPoint, dxPx: number, dyPx: number, shape: Shape, mediaW: number, mediaH: number): NormPoint` (deltas in the same px space as mediaW/H)
  - `coverCrop(srcW: number, srcH: number, dstW: number, dstH: number): Rect` (source rect for object-fit: cover, centered)

- [ ] **Step 1: Write failing tests**

```ts
test('outputSize caps long side at 1080 and keeps even dims', () => {
  expect(outputSize(1170, 2532)).toEqual({ width: 498, height: 1080 });
  expect(outputSize(1920, 1080)).toEqual({ width: 1080, height: 606 });
});
test('outputSize never upscales and floors to even', () => {
  expect(outputSize(640, 480)).toEqual({ width: 640, height: 480 });
  expect(outputSize(641, 481)).toEqual({ width: 640, height: 480 });
});
test('containerSize uses 28% of width; portrait is 3:4', () => {
  expect(containerSize('circle', 1000, 2000)).toEqual({ w: 280, h: 280 });
  expect(containerSize('square', 1000, 2000)).toEqual({ w: 280, h: 280 });
  expect(containerSize('portrait', 1000, 2000).h).toBeCloseTo(373.33, 2);
});
test('containerSize shrinks to fit very wide media (portrait)', () => {
  const s = containerSize('portrait', 3000, 500); // 840x1120 would overflow
  expect(s.h).toBe(500);
  expect(s.w).toBe(375);
});
test('clampPosition keeps container inside media', () => {
  expect(clampPosition({ x: 0.9, y: -0.2 }, 'circle', 1000, 2000)).toEqual({ x: 0.72, y: 0 });
});
test('moveBy converts px delta to normalized and clamps', () => {
  expect(moveBy({ x: 0.1, y: 0.1 }, 100, 200, 'circle', 1000, 2000)).toEqual({ x: 0.2, y: 0.2 });
  expect(moveBy({ x: 0.1, y: 0.1 }, -500, 0, 'circle', 1000, 2000).x).toBe(0);
});
test('containerRect re-clamps a stored position after shape change', () => {
  // circle at bottom edge, switch to taller portrait → must move up
  const r = containerRect('portrait', { x: 0, y: 0.86 }, 1000, 2000);
  expect(r.y + r.h).toBeLessThanOrEqual(2000);
});
test('coverCrop centers and crops the excess axis', () => {
  expect(coverCrop(1280, 720, 280, 280)).toEqual({ x: 280, y: 0, w: 720, h: 720 });
  expect(coverCrop(720, 1280, 280, 373.333)).toMatchObject({ x: 0, w: 720 });
});
```

- [ ] **Step 2:** `npx vitest run src/core/geometry.test.ts` → FAIL (module not found).
- [ ] **Step 3:** Implement the functions in `src/core/geometry.ts`. Use `toBeCloseTo`-safe arithmetic; round normalized results to 6 decimals inside `clampPosition` so exact `toEqual` holds.
- [ ] **Step 4:** Re-run → PASS. `npm run lint && npm run typecheck`.

---

### Task 3: Frame compositor

**Files:**
- Create: `src/recording/drawFrame.ts`, `src/recording/compositor.ts`
- Test: `src/recording/drawFrame.test.ts`

**Interfaces:**
- Consumes: `Shape`, `NormPoint`, `Rect`, `containerRect`, `coverCrop` (Task 2).
- Produces:
  - `type Layout = { shape: Shape; position: NormPoint }`
  - `type MediaSourceEl = HTMLVideoElement | HTMLImageElement`
  - `traceShape(ctx: CanvasRenderingContext2D, shape: Shape, rect: Rect): void` — `beginPath` + `ellipse` for circle, `roundRect(x,y,w,h, 0.22*w)` otherwise.
  - `drawFrame(ctx: CanvasRenderingContext2D, media: MediaSourceEl, camera: HTMLVideoElement, layout: Layout, out: { width: number; height: number }): void`
  - `startCompositor(opts: { canvas: HTMLCanvasElement; media: MediaSourceEl; camera: HTMLVideoElement; getLayout: () => Layout }): { stop(): void }` — sets canvas size from `outputSize` of the media's natural size, runs `drawFrame` on every `requestAnimationFrame` (or whichever loop Task 1's spike validated).

`drawFrame` order: media `drawImage(media, 0, 0, W, H)`; `save` → shadow (`rgba(0,0,0,.45)`, blur scaled from 22px on a 96px container) → `traceShape` → `clip` → mirror (`translate(rect.x + rect.w, rect.y)`, `scale(-1, 1)`) → `drawImage(camera, ...coverCrop(camera.videoWidth, camera.videoHeight, rect.w, rect.h), 0, 0, rect.w, rect.h)` → `restore`; then white ring: `traceShape` + `stroke` with `lineWidth = max(2, round(rect.w * 0.03))`, `strokeStyle = '#fff'`. Skip the camera draw (keep ring) when `camera.readyState < 2`.

- [ ] **Step 1: Write failing tests** using a recording mock ctx (`vi.fn()` for each method, record call order):

```ts
test('draws media full-frame first', ...)        // first drawImage args: (media, 0, 0, 1080, 1920)
test('clips camera to shape and mirrors it', ...) // order: save, beginPath, ellipse, clip, translate(rect.x+rect.w, rect.y), scale(-1,1), drawImage(camera,…), restore
test('square and portrait use roundRect with radius 0.22*w', ...) // roundRect called with r = 0.22 * 302.4 for out 1080 wide
test('strokes a white ring after restore', ...)  // strokeStyle '#fff', lineWidth 9 for w = 302.4
test('skips camera image when camera not ready but still draws ring', ...)
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `traceShape`, `drawFrame`, `startCompositor`.
- [ ] **Step 4:** Run → PASS; lint + typecheck.

---

### Task 4: Media loading, camera access, support detection

**Files:**
- Create: `src/media/loadMedia.ts`, `src/media/camera.ts`, `src/media/support.ts`
- Test: `src/media/camera.test.ts`, `src/media/support.test.ts`, `src/media/loadMedia.test.ts`

**Interfaces:**
- Produces:
  - `type LoadedMedia = { kind: 'video' | 'image'; element: HTMLVideoElement | HTMLImageElement; width: number; height: number; url: string }`
  - `loadMedia(file: File): Promise<LoadedMedia>` — object URL; video element gets `playsInline = true`, `preload = 'auto'`, waits for `loadedmetadata`; image waits for `decode()`. Rejects with `MediaLoadError` (`kind: 'unsupported-type' | 'decode-failed'`) for non `video/*`/`image/*` or load error.
  - `releaseMedia(m: LoadedMedia): void` — `URL.revokeObjectURL`.
  - `CAMERA_CONSTRAINTS: MediaStreamConstraints` = `{ video: { facingMode: 'user', width: { ideal: 720 } }, audio: { echoCancellation: true, noiseSuppression: true } }`
  - `openCamera(md?: MediaDevices): Promise<MediaStream>` — throws `CameraError` with `kind: CameraErrorKind`.
  - `type CameraErrorKind = 'denied' | 'not-found' | 'insecure' | 'unsupported' | 'unknown'`
  - `classifyCameraError(err: unknown, isSecure: boolean): CameraErrorKind`
  - `missingCapabilities(win: Window): string[]` — names among `'mediaDevices'`, `'MediaRecorder'`, `'captureStream'`, `'AudioContext'`.

- [ ] **Step 1: Write failing tests**

```ts
test('classifies NotAllowedError as denied', () => expect(classifyCameraError(new DOMException('', 'NotAllowedError'), true)).toBe('denied'));
test('classifies NotFoundError and OverconstrainedError as not-found', ...);
test('insecure context wins over the error name', () => expect(classifyCameraError(new Error(), false)).toBe('insecure'));
test('openCamera requests echo cancellation on the mic', async () => {
  const md = { getUserMedia: vi.fn().mockResolvedValue(new MediaStream()) };
  await openCamera(md as unknown as MediaDevices);
  expect(md.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: expect.objectContaining({ echoCancellation: true }) }));
});
test('openCamera without mediaDevices throws unsupported', ...);
test('missingCapabilities lists what a fake window lacks', ...);
test('loadMedia rejects non-media files with unsupported-type', async () => {
  await expect(loadMedia(new File(['x'], 'a.pdf', { type: 'application/pdf' }))).rejects.toMatchObject({ kind: 'unsupported-type' });
});
```

(jsdom lacks `MediaStream`; stub it in `src/test/setup.ts` as a minimal class.)

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS; lint + typecheck.

---

### Task 5: Mime choice + elapsed formatting

**Files:**
- Create: `src/recording/format.ts`
- Test: `src/recording/format.test.ts`

**Interfaces:**
- Produces:
  - `MIME_PREFERENCE: readonly string[]` (exact list in Global Constraints)
  - `pickMimeType(isSupported: (t: string) => boolean): string | undefined`
  - `fileExtension(mime: string): 'mp4' | 'webm'`
  - `formatElapsed(ms: number): string`
  - `outputFileName(mime: string, now: Date): string` → `reaction-YYYYMMDD-HHmmss.<ext>` (local time)

- [ ] **Step 1: Write failing tests**

```ts
test('prefers mp4 when supported', () => expect(pickMimeType(t => t.startsWith('video/mp4'))).toBe('video/mp4;codecs=avc1.42E01E,mp4a.40.2'));
test('falls back to webm', () => expect(pickMimeType(t => t === 'video/webm')).toBe('video/webm'));
test('undefined when nothing supported', () => expect(pickMimeType(() => false)).toBeUndefined());
test('fileExtension', () => { expect(fileExtension('video/mp4;codecs=x')).toBe('mp4'); expect(fileExtension('video/webm')).toBe('webm'); });
test('formatElapsed', () => { expect(formatElapsed(12_400)).toBe('0:12'); expect(formatElapsed(65_000)).toBe('1:05'); expect(formatElapsed(600_000)).toBe('10:00'); });
test('outputFileName', () => expect(outputFileName('video/mp4', new Date(2026, 11, 13, 9, 5, 7))).toBe('reaction-20261213-090507.mp4'));
```

- [ ] **Step 2–4:** FAIL → implement → PASS; lint + typecheck.

---

### Task 6: Recording session (audio graph + state machine)

**Files:**
- Create: `src/recording/audioGraph.ts`, `src/recording/sessionReducer.ts`, `src/recording/useRecordingSession.ts`
- Test: `src/recording/audioGraph.test.ts`, `src/recording/sessionReducer.test.ts`

**Interfaces:**
- Consumes: `pickMimeType`, `MIME_PREFERENCE` (Task 5); `LoadedMedia` (Task 4).
- Produces:
  - `getAudioContext(factory?: () => AudioContext): AudioContext` — module singleton.
  - `buildAudioMix(ctx: AudioContext, mic: MediaStream, media?: HTMLVideoElement): MediaStreamAudioDestinationNode` — media source → `dest` **and** `ctx.destination`; mic source → `dest` only. Media element sources cached in a `WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>`; reconnect, never recreate.
  - `type SessionState = { status: 'idle' | 'recording' | 'finishing' | 'done' | 'error'; startedAt?: number; elapsedMs: number; result?: Blob; error?: string }`
  - `type SessionEvent = { type: 'START'; at: number } | { type: 'TICK'; at: number } | { type: 'STOP_REQUESTED' } | { type: 'MEDIA_ENDED' } | { type: 'HIDDEN' } | { type: 'FINISHED'; blob: Blob } | { type: 'FAILED'; message: string } | { type: 'RESET' }`
  - `sessionReducer(state: SessionState, event: SessionEvent): SessionState`
  - `useRecordingSession(args: { canvas: HTMLCanvasElement | null; media: LoadedMedia; mic: MediaStream | null }): { state: SessionState; start(): void; stop(): void; reset(): void }` — `start` must run synchronously inside the tap: `getAudioContext().resume()`, build mix, `MediaRecorder` on canvas video track + `dest` audio track with `pickMimeType(MediaRecorder.isTypeSupported)`, video `currentTime = 0` then `play()`, `recorder.start(1000)`. Wires `ended` → `MEDIA_ENDED`, `document.visibilitychange` hidden → `HIDDEN`, 250 ms interval → `TICK`. Entering `finishing` calls `recorder.stop()` exactly once; `onstop` dispatches `FINISHED` with the joined chunks; pauses media.

- [ ] **Step 1: Write failing tests**

```ts
// sessionReducer
test('START from idle → recording with startedAt', ...);
test('TICK updates elapsedMs only while recording', ...);
test('STOP_REQUESTED, MEDIA_ENDED and HIDDEN each move recording → finishing', ...);
test('second STOP_REQUESTED or MEDIA_ENDED while finishing is a no-op (same object)', () => {
  const s = sessionReducer(recording, { type: 'STOP_REQUESTED' });
  expect(sessionReducer(s, { type: 'MEDIA_ENDED' })).toBe(s);
});
test('START ignored unless idle', ...);
test('FINISHED from finishing → done with result', ...);
test('RESET → idle, clears result', ...);

// audioGraph (fake AudioContext with vi.fn() node factories that record connect targets)
test('mic connects only to the recording destination, never to speakers', ...);
test('media connects to both recording destination and speakers', ...);
test('second mix for the same video element reuses its source node', () => {
  buildAudioMix(ctx, mic, video); buildAudioMix(ctx, mic, video);
  expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
});
test('getAudioContext returns the same instance', ...);
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `sessionReducer` and `audioGraph`, then the hook (glue; not unit-tested beyond the reducer).
- [ ] **Step 4:** Run → PASS; lint + typecheck.

---

### Task 7: Screens and flow (mockup UI)

**Files:**
- Create: `src/App.tsx` (replace placeholder), `src/screens/PickScreen.tsx`, `src/screens/RecordScreen.tsx`, `src/screens/ResultScreen.tsx`, `src/components/ShapePicker.tsx`, `src/components/RecordButton.tsx`, `src/components/RecordTimer.tsx`, `src/components/DragTarget.tsx`, `src/components/ErrorPanel.tsx`, `src/ui/copy.ts`, `src/ui/theme.css`
- Test: `src/components/ShapePicker.test.tsx`, `src/screens/RecordScreen.test.tsx`, `src/App.test.tsx`

**Interfaces:**
- Consumes: Tasks 2–6.
- Produces:
  - `App` screen state: `{ screen: 'pick' } | { screen: 'record'; media: LoadedMedia } | { screen: 'result'; media: LoadedMedia; blob: Blob; mime: string }`
  - `ShapePicker({ value: Shape; onChange(s: Shape): void })` — three `button`s, `aria-pressed`, `aria-label` from copy.
  - `RecordButton({ recording: boolean; onPress(): void })` — `aria-label` "Gravar" / "Parar".
  - `RecordTimer({ elapsedMs: number })` — renders `● ${formatElapsed(ms)}`.
  - `DragTarget({ rect: Rect; canvasEl: HTMLCanvasElement; onMove(dxMediaPx, dyMediaPx): void })` — absolutely positioned over the canvas at `rect` scaled by `canvas.clientWidth / canvas.width`; pointer events with `setPointerCapture`, `touch-action: none`; converts screen px → media px by the same scale.
  - `copy` object: all pt-BR strings (e.g. `pickTitle: 'Escolha um vídeo ou imagem'`, `shapeCircle: 'Círculo'`, `shapeSquare: 'Quadrado arredondado'`, `shapePortrait: 'Retrato (3:4)'`, `record: 'Gravar'`, `stop: 'Parar'`, error messages per `CameraErrorKind` and `MediaLoadError.kind`, `unsupportedBrowser`).

Layout per mockup: canvas fills the screen width, letterboxed on `#141225`; bottom bar = picker pill above record button (10px gap, 12px/16px padding). Recording: picker unmounted, timer pill at top center. Camera opens when the record screen mounts (preview needs it); permission errors render `ErrorPanel` with a "Tentar de novo" button that calls `openCamera` again. Unsupported browser (`missingCapabilities` non-empty, or `pickMimeType` undefined) renders `ErrorPanel` on the pick screen. Layout (`shape`, `position`) lives in a ref read by the compositor plus state for re-rendering the drag target. Video auto-end / stop → when session `done`, App moves to `result`. Result screen: `<video controls playsInline>` of the blob, primary "Salvar ou compartilhar" button (Task 8), secondary "Nova gravação" (back to record with same media) and "Trocar mídia" (back to pick, `releaseMedia`).

- [ ] **Step 1: Write failing tests** (mock `useRecordingSession`, `openCamera`, `startCompositor` with `vi.mock`):

```ts
test('ShapePicker marks circle pressed by default and calls onChange', ...);
test('RecordScreen idle: shows shape picker and "Gravar", no timer', ...);
test('RecordScreen recording: hides shape picker, shows timer "● 0:12" and "Parar"', ...);
test('RecordScreen camera denied: shows denied message and retry calls openCamera again', ...);
test('App: unsupported browser shows unsupported message on pick screen', ...);
test('App: picking a PDF shows unsupported-type message and stays on pick', ...);
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement screens/components and `theme.css` with the mockup values from Global Constraints.
- [ ] **Step 4:** Run → PASS; lint + typecheck.
- [ ] **Step 5: Manual check** on desktop Chrome (`npm run dev`, fake camera ok): drag works before and during recording and is reflected in the output; shape change before recording re-clamps; video auto-stops at end.

---

### Task 8: Save / share

**Files:**
- Create: `src/result/share.ts`
- Modify: `src/screens/ResultScreen.tsx`
- Test: `src/result/share.test.ts`

**Interfaces:**
- Consumes: `outputFileName`, `fileExtension` (Task 5).
- Produces:
  - `toShareFile(blob: Blob, mime: string, now: Date): File` — built when the result screen mounts (not in the click handler).
  - `shareOrDownload(file: File, nav: Pick<Navigator, 'share' | 'canShare'>, doc: Document): Promise<'shared' | 'downloaded' | 'cancelled'>` — calls `nav.share({ files: [file] })` **synchronously** (no `await` before it, iOS needs the tap's activation); `AbortError` → `'cancelled'`; other share errors and no `canShare` → download via a temporary `<a download>` with an object URL revoked after click.

- [ ] **Step 1: Write failing tests**

```ts
test('shares the file when canShare accepts files', ...);
test('calls share synchronously within the call', () => {
  void shareOrDownload(file, nav, document);
  expect(nav.share).toHaveBeenCalledTimes(1); // before any await resolves
});
test('AbortError → cancelled, no download', ...);
test('no canShare → clicks a download link with the file name', ...);
test('share rejects with other error → falls back to download', ...);
```

- [ ] **Step 2–4:** FAIL → implement + wire into `ResultScreen` → PASS; lint + typecheck.

---

### Task 9: PWA shell + device QA

**Files:**
- Create: `public/manifest.webmanifest` (`name: 'Reaction Recorder'`, `display: 'standalone'`, `start_url: './'`, `background_color: '#141225'`, `theme_color: '#26213A'`, icons 192/512), `public/icons/icon-192.png`, `public/icons/icon-512.png`, `public/apple-touch-icon.png` (simple red record dot on ink background)
- Modify: `index.html` (manifest link, `apple-touch-icon`, `viewport-fit=cover`, `apple-mobile-web-app-capable`)
- Create: `docs/qa-alpha.md`
- Delete: `spike/` and its entry in `vite.config.ts`

No service worker in the alpha (offline is not a goal; keeps Capacitor wrapping simple).

- [ ] **Step 1:** Add files; `npm run build` succeeds; `npm run lint && npm run typecheck && npm test` green.
- [ ] **Step 2: Device QA** on a real iPhone (Safari and home-screen install) and an Android phone (Chrome), recording results in `docs/qa-alpha.md`, one line each: pick video; pick image; each of the 3 shapes in preview and output; drag before and during recording shows in output; video auto-stop at end; tap stop early; image source stops only on tap; camera mirrored in output; media + mic audio, no echo; output long side ≤ 1080 and aspect matches source; share sheet opens with the file; save to Photos/Gallery plays; deny camera → message + retry works; lock screen mid-recording → result still produced; second recording with the same video works.
- [ ] **Step 3:** Stop. Hand the user the diff and both result docs for review; after approval, make one commit.
