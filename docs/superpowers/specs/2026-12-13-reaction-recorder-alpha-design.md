# Reaction Recorder — Alpha Design

Date: 2026-12-13
Status: draft, awaiting approval

## Intent

A mobile app where a person picks a video (usually a screen recording) or an image from their device and records a reaction on top of it: front camera + microphone in a draggable container whose shape they choose. The output is a single video with both layers composited.

Screen recording itself is delegated to the phone's built-in recorder. The app's own value is the reaction step, so the alpha validates that first.

## Goals (alpha)

- Pick a video or image from the device.
- Live preview: media in the background, front camera in a draggable container.
- Choose container shape: circle (default), rounded square, portrait 3:4.
- Record: media playback + camera + mic start together; tapping the button stops.
- Preview the result, then save to device or share via the system share sheet.
- Works as a Capacitor app on iOS (native mic audio, see `2026-12-13-ios-native-audio-design.md`) and in Chrome on Android. iOS Safari is not supported.

## Non-goals (alpha)

- In-app screen recording (planned later via Capacitor screen-recorder plugin; see Approaches).
- Pinch-to-resize the container.
- Changing shape during recording.
- Editing, trimming, filters, text, multiple takes, cloud storage, accounts.
- Choosing the output aspect ratio.

## Anti-goals

- Requiring a server to produce the final video. Everything stays on the device.
- Choices that block wrapping the same code in Capacitor later.

## Constraints

- Mobile browsers cannot capture the device screen (`getDisplayMedia` is unavailable on iOS Safari and Android Chrome), so source media comes from the gallery.
- Camera and mic need HTTPS (localhost is fine for development).
- iOS Safari is the riskiest target for in-browser compositing (canvas capture, MediaRecorder output format, audio mixing). Validate it on a real iPhone before building the rest.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | PWA, user imports media from gallery | Ships fast on both platforms with no store. Costs one extra step: record with the OS recorder first. |
| B | Capacitor + screen recorder plugin | Everything happens in-app. Android works via plugin; iOS system-wide capture needs a custom Broadcast Upload Extension in Swift plus stricter App Store review. |
| C | Fully native (RN/Flutter/Swift+Kotlin) | Not justified until A/B hit performance limits. |

Picked A because the reaction step is the product. A's web code carries over unchanged into B later.

## Decided by the user

- Approach A (PWA, import media).
- Source can be a video or an image.
- "Format" means the shape of the reaction container.
- No pinch-resize and no mid-recording shape changes in the alpha.

## Builder's calls (proposed, open to correction)

- **Stack:** Vite + TypeScript + React. Capacitor-compatible; React chosen for state across the pick → record → preview flow.
- **Shapes:** offer all three, circle as default. Container width ≈ 28% of the media width, fixed.
- **Position:** stored normalized (0–1) relative to the media so preview and output match. Clamped inside the media bounds. Dragging during recording is captured in the output.
- **Compositing:** draw each frame to a `<canvas>` (media + clipped camera), record `canvas.captureStream()` with `MediaRecorder`.
- **Audio (Android):** mix media audio + mic via Web Audio (`MediaElementSource` + mic source → `MediaStreamDestination`), added to the recorded stream. On iOS the audio is native; see `2026-12-13-ios-native-audio-design.md`.
- **Output:** same aspect ratio as the source, long side capped at 1080 px, 30 fps. Container (`video/mp4` or `video/webm`) is whichever the browser's `MediaRecorder` supports, preferring mp4.
- **Image source:** static background; recording length is up to the user.
- **Video source:** recording stops automatically when the video ends, or earlier on tap.
- **Camera mirroring:** mirrored in both preview and output (selfie convention).
- **Save/share:** Web Share API with file when available, download link as fallback.
- **First step of the plan:** a throwaway iOS spike that validates canvas capture + audio mix + mp4 output on a real iPhone.

## Left to the builder

- Visual styling beyond the approved mockup (shape picker above the record button; only the timer and stop button while recording).
- Error and permission-denied states (camera/mic denied, unsupported browser).
- PWA manifest/icons.
