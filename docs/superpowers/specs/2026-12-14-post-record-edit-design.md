# Post-record edit step — design

Date: 2026-12-14 · Status: draft for approval

## Intent

The app exists to give reactions better audio than iOS call-mode capture. Today the voice/video
balance is chosen *before* recording (sheet sliders) and baked into the export, so a bad balance
means re-recording. This adds an edit step after recording where the user sets the voice and video
volumes while hearing the result, then saves. It also tidies the spike UI around that step.

## Goals

- Before recording, see the source video and the **live camera** together, position the bubble,
  and get a **3-2-1 countdown** on Record.
- After Stop, land on an **edit screen**: recorded video with live preview, two sliders
  (🎙 Voz, 🎬 Vídeo) in dB, actions **Novo vídeo** / **Salvar**.
- Voice can go **above** its recorded level (boost), without clipping the export.
- What is heard in the preview is what gets exported.
- Works in the **iOS app and the web**.
- Before recording, the sheet controls **Ganho do mic** (applied to the captured voice) and
  **Nível do vídeo** (starting value for the edit step).

## Non-goals

- Trimming, cutting, effects or per-segment volume automation.
- Changing the native capture path (CAF mic recording, session gate).
- Moving the spike to React (`src/App.tsx` stays a stub; that is the alpha plan's job).

## Anti-goals

- Export that sounds different from the preview.
- Voice quality loss versus today (no extra lossy step on the voice before the final encode).
- A confirmation dialog anywhere in this flow.

## Approaches considered

| | Preview | Export | Verdict |
|---|---|---|---|
| **A. One Web Audio mix (picked)** | `AudioContext` graph: muted video + voice + source buffers through gain nodes and the mix limiter | Same graph in `OfflineAudioContext` → `AudioBuffer`. iOS: WAV → `NativeAudio.compose` (volume 1, no source). Web: mediabunny copies the video packets and encodes the audio. | One code path for preview and export on both platforms; boost and limiter for free; no Swift mixing changes. Costs a new dependency (mediabunny) and decoding audio in the WebView. |
| B. Re-compose natively on each change | Play the composed mp4 | `compose()` as today | Seconds of wait per slider move; `AVAudioMix` volume is documented as 0–1, so no boost; web left out. |
| C. Native `AVPlayer` with live `audioMix` | Native player view over the WebView | `compose()` | Native-only, needs a native video view layered with web UI; web left out. |

The user picked live preview, boost, iOS + web, and mediabunny for the web export.

## Decided

**Flow** (validated in the visual companion):

1. Choose video — unchanged.
2. Ready — the **front camera opens live** as soon as a video is chosen (video only, mirrored, in
   the bubble), so the user sees the source's first frame + themselves and drags the bubble into
   place (existing drag code). A "Arraste sua câmera para posicionar" chip shows until the first
   drag. Headphones hint becomes a visible chip when the route is `speaker`. The source stays on
   its first frame; recording always starts at 0:00 (no scrub before recording — user's pick).
   Camera is released on entering Edit and reopened on "Novo vídeo"; on the web the mic is still
   requested only at Record (two permission prompts, so the mic is never live early).
2c. Countdown (new) — tapping Record dims the stage and shows 3 → 2 → 1, one per second, silent
   (a beep would leak into the mic without headphones). Tapping the button again cancels back to
   Ready. At 0 the source starts playing and the recorders start together. iOS: `startMic()` is
   called when the countdown starts so audio is flowing at 0; the existing offset math trims the
   head. Web: `AudioContext.resume()` and `getUserMedia({ audio })` run inside the Record tap
   (user activation), recorders start at 0.
3. Audio sheet — *Ganho do mic* (dB, tick at 0), *Nível do vídeo* (dB, tick at 0),
   *Brilho da voz* (unchanged); the technical log becomes a "Diagnóstico ›" link.
4. Recording — voice level meter above the stop button.
5. Edit (new) — screen A: video + play/scrub on top, sliders and actions in a bottom panel.
6. Saving — progress inside the Salvar button; on finish the share sheet opens (iOS: "Salvar
   vídeo"; web: download).
7. After saving — stay on the edit screen with a toast "Vídeo pronto · Compartilhar". The old
   Result screen is removed; "Regravar"/"Gravar de novo" becomes **Novo vídeo** (back to Ready,
   same source video).

**Audio model.** A take is `{ video, voice, source?, voiceOffsetSec, sourceStartSec, durationSec,
voicePreGainDb }`.

- Voice on the timeline: starts at `voiceOffsetSec` (negative trims its head), as `compose()` does
  today with `micOffsetSec()`.
- Source audio: source time = `sourceStartSec + t`.
- Mix graph: voice → voiceGain ┐, source → sourceGain ┤ → existing mix limiter (−2 dB, makeup
  cancelled) → destination. Gain = `dbToGain(voicePreGainDb) × sliderGain(voiceDb)`.
- **Ganho do mic**: web applies it live in the capture chain (recorded voice already includes it,
  `voicePreGainDb = 0`); iOS records raw CAF, so it is carried as `voicePreGainDb` into the mix.
  Same audible result on both.

**Capture changes.**
- Web: canvas video goes to a video-only `MediaRecorder`; the processed voice (after mic gain) goes
  to a second, audio-only `MediaRecorder`. Their `onstart` times give `voiceOffsetSec`. The speaker
  still plays the source at full volume.
- iOS: unchanged, except `compose()` is no longer called on stop.

**Export.**
- iOS: render mix → 16-bit stereo WAV → `writeToCache` → `NativeAudio.compose({ videoPath,
  micPath: wav, micOffsetSec: 0, micVolume: 1 })` (no `sourcePath`). No Swift change to compose.
- Web: mediabunny `Conversion` (`composable: true`, `audio: { discard: true }`) copies the video;
  an `AudioBufferSource` adds the mix (AAC in mp4, Opus in WebM, matching the recording's container).

**New dependency:** `mediabunny` (installed, 1.66.7). Alternatives rejected: ffmpeg.wasm (~30 MB,
slow on iPhone), mp4-muxer (deprecated in favour of mediabunny).

**Refactor**, in its own commit before the feature: split `spike/spike.ts` into screen state,
capture, and audio helpers; move `withoutMakeupGain` / `createMixLimiter` to `src/` so the mixer
can reuse them. No behaviour change in that commit.

## Builder's calls (marked as mine, open to correction)

- Slider ranges: Voz −24…+12 dB (default +6, raised from 0 after device takes measured −16.9 and −15.7 LUFS; target ≈ −14), Vídeo −30…+6 dB (default from the sheet's
  *Nível do vídeo*, initial −4.5 dB ≈ today's 0.6), Ganho do mic −12…+12 dB (default 0).
  The bottom of each edit slider means mute.
- Mapping from slider to gain (mute floor, snap near 0 dB) is a small pure function the user
  writes (`sliderDbToGain`).
- Preview restarts the audio sources on play/seek and stops them on pause; drift between the video
  element and the audio clock over a few minutes is accepted for preview only.
- Native voice meter: a `level` event from the existing input tap in `NativeAudioPlugin.swift`
  (RMS per buffer, throttled to ~15 Hz). Web meter: `AnalyserNode` on the voice chain.
- If `canEncodeAudio('aac')` is false on the web, show an error naming the codec; adding
  `@mediabunny/aac-encoder` is a follow-up, not part of this change.

## Risks to verify on device

- `decodeAudioData` of the native CAF in WKWebView. Fallback: `stopMic` also writes WAV.
- `decodeAudioData` of a large source video (whole file read into memory) on iPhone.
- WAV over the Capacitor bridge: ~55 MB for 5 min stereo → ~19 chunked writes; check time.
- WebCodecs `AudioEncoder` (AAC) in the user's Safari version.

- Opening the camera at Ready on iOS while the native session is prepared: the session gate
  (`sessionProblems`) must still pass at "camera open" (video-only `getUserMedia` today passes).

## Tests

- Unit (Vitest): countdown sequencing with fake timers (ticks, cancel, fires once), timeline scheduling (`clipStart`), dB/gain helpers, WAV header and sample
  clamping, offset math for the web recorders.
- Not unit-testable in jsdom: Web Audio graphs, mediabunny, native compose — checked on device.

## Addendum: audio refinement ("present and smooth")

Supersedes the mix graph and the Voz default above, and brings ducking into scope.

- Both platforms record the voice unprocessed; the chain lives in `src/audio/mix.ts`, so preview
  and export match.
- Voice and source are each leveled to −18 LUFS (BS.1770). Voice: 90 Hz high-pass, presence at
  4 kHz ("Brilho da voz"), compressor −24 dB / knee 12 / 3:1 / 10 ms / 200 ms.
- Source ducks −6 dB under speech: 150 ms attack ahead of the phrase, 300 ms hold, 600 ms release.
- The final mix is normalized to −14 LUFS before the existing limiter.
- Voz defaults to 0 dB.
