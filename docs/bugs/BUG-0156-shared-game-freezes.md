---
id: BUG-0156
title: A shared game freezes, lags both computers, and turns a slow viewer's voices robotic
status: fixed-watching
area: calls / screen share
location: dashboard/apps/web/src/app/(app)/chat/call-quality.ts
related:
  - dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts
  - dashboard/apps/web/src/app/(app)/chat/desktop-share-picker.tsx
  - clients/desktop/src/main/screen-share.ts
  - dashboard/apps/web/src/app/(app)/chat/call-pressure.ts
  - dashboard/apps/web/src/app/(app)/chat/call-layer.ts
  - dashboard/apps/web/src/app/(app)/chat/screen-preview.ts
  - dashboard/docker/docker-compose.yml
  - docs/bugs/BUG-0036-watched-screen-share-arrives-at-540p.md
reported: 2026-11-30
fixed: 2026-11-30
fix_commit: "fix(calls): a shared game keeps moving, and the desktop share picker stops filming once you pick"
---

## What was seen

Somebody shared Minecraft in a call. The people watching saw the game freeze, or
stay on one picture, while the pointer and the other windows in the share kept
updating. It happened from Polaris Desktop and from the plain browser alike.

## Cause (reproduced)

`screenTuning` (`call-quality.ts`) gave every shared screen the degradation
preference `maintain-resolution`, a game included. That was BUG-0036's fix, so
a page of text would never be sent soft. Held at its full size, a high-motion
picture overshoots its bit allowance on almost every frame, and the encoder's
frame dropper throws those frames away. The browser reports
`qualityLimitationReason: "none"` while it does this, so Automatic never saw a
problem and never stepped down. On Automatic, a share that had already been
stepped down was hinted `detail`, which also keeps resolution.

Reproduced in headless Chrome (playwright's Chromium, `--mute-audio`, no
window). Two peer connections on one machine, VP8, one encoding with the call's
own caps. The "screen" was a synthetic high-motion canvas captured at 60 fps.
Counts are per second from `getStats`, over 25 s (the 1080p row over 20 s):

| Source | Hint / preference | Captured | `framesEncoded` | `framesSent` | Received | Sent size | `qualityLimitationReason` |
|---|---|---|---|---|---|---|---|
| 1440p60, 12 Mbps cap | motion / maintain-resolution (before) | 62.6 | 1.9 | 1.9 | 1.9 | 2560x1440 | none |
| 1080p30, 6 Mbps cap (Automatic stepped down) | detail / maintain-resolution (before) | 62.5 | 2.5 | 2.5 | 2.5 | 1920x1080 | none |
| 1440p60, 12 Mbps cap | motion / maintain-framerate | 62.6 | 48.1-54.5 | same | same | 640x360-960x540 | bandwidth |
| 1080p30, 6 Mbps cap | motion / maintain-framerate | 62.5 | 29.8 | 29.8 | 29.8 | 1280x720 | bandwidth |
| Still page, 1440p60 | motion / maintain-resolution | 62.5 | 43.3 | 43.3 | 43.3 | 2560x1440 | none |

`framesDropped` on the receiver was 0 in every case: the frames were never
encoded, so none were lost in transit.

The still page shows why the preference cannot simply flip for every share. A
page of text keeps its full size under `maintain-resolution` and encodes most
of its frames. Under `maintain-framerate` the same page went out at 1080p
instead of 1440p, which is BUG-0036 again.

Ruled out or not the main cause:

- **The desktop app's capturer.** The freeze also happens in the browser, and
  the encoder-only reproduction above shows it without any capturer.
- **Windows Graphics Capture flags in Electron.** No flag was changed. A game
  in exclusive fullscreen cannot be captured as a window on Windows. Discord
  documents the same limit for its own window capture and recommends borderless
  mode (support article 9410427556375). That part is not fixable from Electron.
  The picker now says so on the Applications tab.
- **`contentHint`.** "detail" only matters together with `maintain-resolution`
  above. The hint alone does not freeze anything.

## Fix

- **A starving share is retuned for motion** (`screenFramesFrom`,
  `screenStarved` in `call-quality.ts`, and the watch in `use-sfu-call.ts`).
  Every 2 s the sender compares the frames captured from the screen with the
  frames encoded on its largest active copy. A share that encodes less than a
  quarter of what it captures, on two readings in a row, after its first 6 s
  (while the line's estimate is still climbing, a still page drops frames too),
  is switched in place to hint `motion` and `maintain-framerate`. That is the
  W3C default for a motion track (mst-content-hint, section 4.3). It stays that
  way until the next pick. Text, which does not starve, keeps BUG-0036's
  behavior. Rungs below 15 fps are not judged.
- With the watch reproduced in the same harness, the game switched at 8 s and
  then kept its frame rate. A still page at 1440p60 was never switched: 44.4
  encoded/s at 2560x1440 over 20 s.
- **Picker note:** the Applications tab says that a game in exclusive
  fullscreen can come out black or frozen, and to use borderless or windowed
  mode, or share the entire screen.

## Verified

- `test/chat/call-quality.test.ts`: the motion tuning, the stats reading, and
  starving vs. still vs. too-early readings.
- `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p .` in apps/web:
  no errors.
- The headless Chrome reproduction above.

## Not verified

- Not tried on a real PC with a real game, nor through the media server with
  simulcast and real subscribers. The reproduction uses one encoding over a
  loopback connection.
- Whether the first 6-8 s of a game share is still visibly frozen before the
  switch, on a real line.

## Second report: the mouse lags on both computers, and a slow viewer hears robots

The same evening: "every time he presses Share screen, the mouse lags for him
and for me". The viewer, on a ~1.3 Mbps downstream with bursty loss, also heard
the caller robotic.

### Causes (measured)

Headless Chromium 156 (playwright, `--mute-audio`, no window), one browser per
side so each side's CPU is its own (`SystemInfo.getProcessInfo`, all
processes). Synthetic 2560x1440 60 fps high-motion source from a worker, VP8.
The machine is a 16-core desktop, so a typical PC pays a larger share.

- **Not the page's main thread.** Pointer events reached their handler in
  0.4-0.9 ms (p50) and ~15 ms (p95, one frame) in every case, before and after,
  with zero long tasks on either side. The lag is the whole machine being busy,
  which is why the mouse lagged everywhere and not only in the call.
- **Sharer: the own-screen preview.** The tile showing your own share drew the
  capture itself, full size at up to 60 fps. Measured: generator alone 0.20
  cores; plus a full-rate 1440p preview 1.34 cores (+1.14). With the fake
  display capture (20 fps max): no preview 0.13, full preview 0.31, clone held
  to 15 fps / 1280 px 0.15 cores. Sharing the entire screen also films the
  preview, so the share never has a still frame.
- **Sharer: the encode.** Source size at up to 60 fps plus two simulcast
  copies: 1.13 cores for the three VP8 encoders alone in this harness; a
  published LiveKit comparison measured 104-142% CPU for 1440p VP8 on Windows
  (gethopp.app, "Screen Sharing with WebRTC and LiveKit: Finding the Best
  Encoder"). Automatic only stepped down when the encoder itself reported
  `cpu`, after the machine was already starved.
- **Viewer: decoding the top copy.** A focused or full-screen share always
  asked for the top copy (BUG-0036). Receiving CPU: top 1440p 0.57 cores,
  1080p30 copy 0.27, 720p15 copy 0.10. VP8 is software-decoded on most Windows
  GPUs, so this is processor time.
- **Slow viewer: video crowding out the voice.** LiveKit's `allow_pause`
  defaults to false (`DefaultConfig` in livekit/livekit `pkg/config/config.go`),
  so the server keeps forwarding at least the lowest copy even when it does not
  fit, and a focused share asked for the top one. Emulated with CDP network
  conditions on the receiver (1.3 Mbps down, 2% loss, 40 ms), voice plus a
  forced video floor, 15 s:

| Video forwarded | Voice loss | Voice concealed | Jitter buffer |
|---|---|---|---|
| 3 Mbps copy (before) | 1.5% | 16.6% (robotic) | 789 ms |
| 1.5 Mbps lowest copy | 2.2% | 1.4% | 253 ms |
| paused (after, `allow_pause`) | 1.5% | 1.5% | 27 ms |

  Audio was already published with `priority`/`networkPriority` "high" and RED
  (livekit-client 2.23 sets "high" for every audio publish), so that was not
  the gap.

### Fix

- **The system's CPU pressure is read** (`call-pressure.ts`, the Compute
  Pressure API, Chrome/Electron 125+:
  developer.chrome.com/docs/web-platform/compute-pressure). While it reports
  `serious` or `critical`:
  - the sender's Automatic reads it as `cpu` (`senderHealthFrom`) and steps
    the share down;
  - a focused screen asks for the copy its tile needs instead of the top one
    (`layerWant`).
  Strain is lifted after 2 min of calm, so the call does not flip copies every
  few seconds. A browser without the API behaves as before.
- **The viewer's own line is read too.** Every 3 s the call sums the incoming
  voices' loss and concealment (`audioLinkTroubled`): 5% loss or 8% concealed,
  twice in a row, makes the tiles ask for lighter copies as above.
- **The media server may pause a video that does not fit**
  (`congestion_control.allow_pause: true` in the compose LiveKit config), so the
  voice keeps the line. It resumes by itself when the estimate has room. This
  reaches a deployment with the next update.
- **Your own share is previewed from a clone** held to 15 fps and 1280 px
  (`screen-preview.ts`). What is sent, the recording and the pop-out keep the
  full capture.

Checked end to end in headless Chromium with emulated pressure
(`Emulation.setPressureStateOverride`): nominal -> focused tile asks the top
copy, sender health `none`; serious -> tile asks 1280x720, health `cpu`; calm
for 3 s -> still held; watch stopped -> back to the top copy.

### Not verified

- A real PC with a real game, real GPU compositing, and a real lossy ISP path.
  The numbers above are headless (software compositing) on a 16-core machine.
- The media server's pause behavior: no container was run here. It is LiveKit's
  own documented setting, not exercised.
- How often Windows reports `serious` while a game runs: if it does so
  constantly, Automatic will hold the share at a lower rung during games, which
  is the intended trade.

## If it happens again

For lag: Task Manager's CPU and GPU per process on both computers while
sharing, and whether the viewer had the share focused or full screen. For a
robotic voice: the viewer's `chrome://webrtc-internals` audio `inbound-rtp`
(`packetsLost`, `concealedSamples`, `jitterBufferDelay`) and video
`bytesReceived`, and a speed test of their downstream.

For a freeze, collect `chrome://webrtc-internals` (or the desktop app's equivalent) from the
sender while sharing: `framesEncoded` and `frameWidth` per `outbound-rtp`, the
`media-source` frames, and `qualityLimitationReason`. Also note whether the game
runs in exclusive fullscreen.
