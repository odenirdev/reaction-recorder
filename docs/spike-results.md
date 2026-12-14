# iOS spike results

URL: `https://<lan-ip>:5173/spike/` (run `npm run dev`, accept the self-signed cert).
Procedure: pick a ~15 s screen recording from the gallery, Start, wait, Stop (or let it end).

## iPhone (Safari)

- iOS version:
- Chosen mime (`mime:` / `recorder.mimeType:` lines):
- Result plays in Safari:
- Result plays after save to Photos:
- Video frames move for the whole duration (not frozen):
- Media audio audible:
- Mic audible:
- No echo/doubling:
- A/V in sync (clap test):

### Audio tuning (decided)

- Mic constraints: browser defaults (`audio: true`). Echo-cancellation-only (NS/AGC off) was worse.
- Recording mix: mic volume 3.6, video volume 0.6; speaker plays the video at full volume.
- Known limitation: voice sounds slightly muffled — iOS voice processing (echo cancellation) cuts highs; not fixable from the page (WebKit bugs 192932, 326286). Headphones avoid it. Revisit with a native audio-session plugin in the Capacitor phase.

## iOS app — native audio gate (Capacitor)

Build: `npm run build && npx cap sync ios && npx cap open ios`, run on the iPhone. The app opens the spike; the log (audio sheet) shows `native route`, `gate (...)` and every `sessionChange`.
Run each route: wired headphones, AirPods, speaker.

- Gate stays `ok` after camera open, video playing, and during the take (wired / AirPods / speaker):
- Any `sessionChange (categoryChange)` while recording:
- AirPods: outputs `BluetoothA2DPOutput`, inputs `MicrophoneBuiltIn`:
- Voice (the `<audio>` under the result) sounds full-band vs. the web recording:
- `start offset mic − video` (ms):

## Android (Chrome)

- Android / Chrome version:
- Chosen mime:
- Result plays in Chrome:
- Result plays after save to Gallery:
- Video frames move for the whole duration:
- Media audio audible:
- Mic audible:
- No echo/doubling:
- A/V in sync (clap test):
