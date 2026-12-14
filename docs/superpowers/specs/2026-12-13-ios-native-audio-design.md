# Reaction Recorder — iOS Native Audio Design

Date: 2026-12-13
Status: approved (2026-12-14)
Amends: `2026-12-13-reaction-recorder-alpha-design.md` (iOS target, audio pipeline, output)

## Intent

Excellent voice audio is the reason this app exists. The user paid for an App Store reaction app whose mic was stuck in iOS "call mode" (voice processing: echo cancellation that muffles the voice and cuts highs), with no way to change it.

The alpha's web pipeline has the same problem: every `getUserMedia` on iOS (Safari, Chrome iOS, home-screen PWA, Capacitor WKWebView) goes through WebKit's voice processing (WebKit bugs 192932, 326286; see `docs/spike-results.md`). The page has no access to `AVAudioSession`. So on iOS the alpha ships as a Capacitor app that records the mic natively.

## Goals (alpha, iOS)

- iOS runs as a Capacitor app; the existing web UI (pick → preview → record → result) is reused.
- With headphones connected, the mic is recorded **without voice processing**: full-band voice, no "call mode".
- With Bluetooth headphones (AirPods), playback goes to the headphones in high quality (A2DP) and the voice is recorded by the iPhone's built-in mic, never the headset's call-quality (HFP) mic.
- Final video = web-composited frames (media + camera) + native mic + the source video's audio taken from the file (not re-recorded through the air).
- Voice and frames in sync: clap test within ±40 ms.

## Non-goals

- Native audio on Android. Android stays in Chrome, web pipeline unchanged (its spike section is still unfilled).
- Supporting iOS Safari or the iOS home-screen PWA.
- Clean audio without headphones (physics: the mic hears the speaker).
- Changing audio mode mid-recording.
- App Store release. Alpha distribution is TestFlight (internal testers) or Xcode.

## Anti-goals

- Shipping voice-processed ("call mode") voice when headphones are connected. That is the failure this app exists to avoid, even if everything else works.
- Streaming audio through the Capacitor bridge in real time (base64 over the bridge adds latency and drops quality).
- Requiring a server. Everything stays on the device.

## Constraints

- Requires the paid Apple Developer account (user has it), Xcode, a real iPhone. The simulator has no real mic routing.
- `Info.plist`: `NSMicrophoneUsageDescription`, `NSCameraUsageDescription`.
- The camera stays in the web layer (`getUserMedia({ video: true, audio: false })`). Unverified risk: WebKit may reconfigure the shared `AVAudioSession` when it opens the camera or plays the `<video>` element, overriding the native configuration. **Validated by a spike before anything else** (see Plan order).
- The source file and the web recording live in the WebView as `File`/`Blob`. The native side needs them on disk, so they are written through the bridge (chunked, see Builder's calls).

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Native mic to file + native final mux | Mic at full quality, nearly all web code reused, small plugin (session, record, mux). Sync depends on start timestamps from both sides. |
| B | Native mic streamed live to JS, Web Audio mix stays | Keeps the current flow, but audio crosses the bridge as base64: latency, glitches, and WKWebView's `MediaRecorder` still encodes the audio. Works against why the app exists. |
| C | Fully native recording (camera, compositing, audio in AVFoundation) | Best quality and sync, but rewrites the core in Swift and forks the Android implementation. Too costly for an alpha; becomes the fallback if the spike fails. |

The user picked A.

## Decided by the user

- Native audio is part of the alpha; iOS ships as a Capacitor app.
- Approach A.
- iOS Safari is not supported: opening the web app in iOS Safari (or the iOS PWA) shows a notice to use the app instead of recording with muffled audio.
- The user has a paid Apple Developer account.

## Design

### Platform split

- `Capacitor.isNativePlatform()` on iOS → native audio pipeline (below).
- iOS outside the app (Safari, Chrome iOS, PWA) → "use the app" notice, no recording.
- Android Chrome → current web pipeline (canvas + Web Audio mix + `MediaRecorder`), unchanged.

### Recording flow (iOS app)

1. **Prepare** (on entering the record screen): plugin configures the session and reports the route (`headphones` | `bluetooth` | `speaker`). UI shows a hint when on speaker: "Use headphones for the best audio."
2. **Start**: plugin starts the mic and returns once audio is flowing, with its start time. Then the web starts `MediaRecorder` on `canvas.captureStream()` (**video only**, no audio track) and media playback, recording its own start time at `MediaRecorder`'s `start` event.
3. **Stop**: web stops `MediaRecorder`; plugin stops the mic and returns the mic file + start time.
4. **Compose**: web writes the recorded video blob (and, for a video source, the source file) to the app cache; plugin builds the final mp4 with `AVMutableComposition` + `AVAssetExportSession`:
   - video track: the web recording,
   - audio track 1: native mic, shifted by `micStart − videoStart`,
   - audio track 2 (video source only): source file's audio from 0 for the recording's duration (playback starts with recording, no pauses in the alpha),
   - per-track volume via `AVMutableAudioMix`.
5. **Result**: preview the composed file; share through the system share sheet (includes "Save Video").

### Audio session (native)

| Route | Session | Voice processing | Input |
|---|---|---|---|
| Wired / USB headphones | `.playAndRecord`, mode `.videoRecording` | off | built-in mic |
| Bluetooth headphones | `.playAndRecord` + `.allowBluetoothA2DP` (not `.allowBluetooth`/HFP), mode `.videoRecording` | off | built-in mic |
| Speaker | `.playAndRecord` + `.defaultToSpeaker` | **on** (AVAudioEngine input `setVoiceProcessingEnabled(true)`) | built-in mic |

Capture via `AVAudioEngine` input tap → `AVAudioFile` (AAC or PCM, 48 kHz mono), so both voice-processing on and off use the same code path.

### Plugin API (sketch)

```ts
interface NativeAudioPlugin {
  prepare(): Promise<{ route: 'headphones' | 'bluetooth' | 'speaker' }>;
  startMic(): Promise<{ startedAtMs: number }>;          // epoch ms, after first buffer arrives
  stopMic(): Promise<{ path: string; startedAtMs: number; durationMs: number }>;
  compose(opts: {
    videoPath: string;           // web recording (video only)
    videoStartedAtMs: number;
    micPath: string;
    micStartedAtMs: number;
    sourcePath?: string;         // video source only
    micVolume: number;
    sourceVolume: number;
  }): Promise<{ path: string }>;
  addListener(event: 'routeChange' | 'interruption', ...): ...;
}
```

## Builder's calls (proposed, open to correction)

- **Speaker route records with voice processing on**, plus the headphone hint, instead of blocking recording without headphones. Reason: recording still works for a quick take; bleed-free is better than muffled-free when the speaker plays.
- **Built-in bottom mic by default.** With a wired/USB headset that has a mic, the record screen asks whether to use it (unanswered = iPhone); unplugging forgets the choice. Bluetooth mics are never offered: they are call-quality (HFP).
- **Sync clock:** both sides report epoch ms (`Date.now()` / `Date().timeIntervalSince1970`). A constant correction (ms) is tuned with the clap test and kept in config.
- **Route change mid-recording** (e.g. headphones unplugged): keep recording with the session chosen at start; no mode switch. **Interruption** (call, Siri): stop the take, discard it, show a message.
- **Volumes:** the old 3.6 / 0.6 mix was tuned for processed audio and does not carry over. Re-tune on device; start at mic 1.0, source 0.6.
- **Writing blobs to disk:** `@capacitor/filesystem` `writeFile` + `appendFile` in chunks (base64) into `Directory.Cache`. Cleaned up after share.
- **Share:** `@capacitor/share` with the composed file path.
- **"Use the app" notice** on iOS Safari has no link for now (TestFlight internal only).
- **Distribution:** TestFlight internal testers; Xcode install for development.

## New dependencies (flagged)

| Package | Why | Alternative |
|---|---|---|
| `@capacitor/core`, `@capacitor/cli`, `@capacitor/ios` | the app shell | none for approach A |
| `@capacitor/filesystem` | write the web recording / source file where native can read them | custom plugin method receiving chunks (more Swift, no gain) |
| `@capacitor/share` | share/save the composed file | Web Share API with a `File` (would require reading the native file back into JS) |
| Local plugin `native-audio` (Swift, in-repo) | session, mic, compose | `capacitor-voice-recorder` — rejected: no control over session mode/voice processing |

## Plan order

1. **Spike (throwaway, real iPhone, wired and AirPods):** Capacitor shell + minimal Swift that sets the session (table above) and records the mic while the WebView has the camera open via `getUserMedia` and plays a `<video>`. Check: (a) session is not overridden by WebKit (`AVAudioSession.mode` and `inputDataSource` logged during recording), (b) voice sounds full-band compared with the current web recording, (c) with AirPods, playback is A2DP and input is the built-in mic.
   - If (a) fails → stop and revisit: approach C (native camera) becomes necessary.
2. Plugin: prepare / startMic / stopMic.
3. Web: iOS branch (video-only `MediaRecorder`, timestamps, write blobs to cache).
4. Plugin: compose + share.
5. Sync calibration (clap test) and volume tuning.
6. iOS Safari notice; Android path regression check.

## Left to the builder

- Mic file format (AAC vs PCM) and export preset, as long as the voice is not audibly compressed.
- Error states: mic/camera denied, export failure, disk full.
- Progress UI while composing.
- How the chunk size for blob writes is chosen.

## Verification that tests cannot give

- Voice quality, sync and routing must be checked by ear on a real iPhone (wired, AirPods, speaker). Unit tests cover the web branching and the compose-options math only.
