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
