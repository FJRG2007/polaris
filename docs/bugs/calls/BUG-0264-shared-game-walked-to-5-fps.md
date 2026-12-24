---
id: BUG-0264
title: A shared game on Automatic ends up at 720p and five frames a second
status: fixed-watching
area: calls / screen share
location: dashboard/apps/web/src/app/(app)/chat/call-quality.ts
related:
  - dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts
  - docs/bugs/calls/BUG-0161-shared-game-freezes.md
  - docs/bugs/calls/BUG-0036-watched-screen-share-arrives-at-540p.md
reported: 2026-12-02
fixed: 2026-12-02
---

## What was seen

During a call on the owner's instance (2026-12-02, about 21:52 UTC onwards) a
participant shared a Roblox window from Polaris Desktop. The people watching saw
very few frames a second and a soft picture. The sharer had not picked a
quality; the screen was on Automatic.

## Evidence from the media server

Read from the LiveKit logs on the server, 21:21-22:01 UTC:

- The share was published three times (21:52:20, 21:54:49, 21:54:56), each as
  `SCREEN_SHARE`, 1920x1080, `video/VP8`, two simulcast layers: 1280x720 at
  1.5 Mbps and 1920x1080 at 6 Mbps. 6 Mbps is the screen ladder's "high" rung,
  so every publish started at Automatic's ceiling. VP8 rather than H.264
  because the call is end-to-end encrypted (`"encryption": "GCM"`), which is
  the intended fallback: two software VP8 encoders on the sharer's machine.
- The sharer was on the same LAN as the server: remote host candidate
  192.168.1.248, selected pair UDP to 192.168.1.142:7882, connection type
  `udp`, connect time 335 ms. No ICE pair switches for the sharer.
- Zero "clock skew against media path" lines in the window, so no late,
  bunched media of the kind the relay's UDP-in-TCP causes.
- The only ICE churn (502 "ice reconnected or switched pair" lines) belonged
  to one other participant's publisher transport, flipping between the LAN
  and the relay's public address every 2-10 s. That is its own upload, not
  the screen share's path.

The network between the sharer and the server is therefore ruled out for the
upload. What the share was sent at after publishing is not in the server's
logs: Automatic retunes in place without republishing.

## Cause (from the code; the sharer's own stats were not captured)

1. A game keeps the whole machine busy for as long as it runs. Since BUG-0161,
   `senderHealthFrom` reads a strained machine (`call-pressure`) as the
   encoder's own "cpu" limitation.
2. `driftAuto` treated every kind of trouble alike. Three such readings
   dropped the screen one rung, and the reading never cleared while the game
   ran, so the share walked high (1080p30) -> medium (1080p15) -> low (720p at
   5 fps) and could never climb, because climbing needs no limitation at all.
3. The frames-encoded watch that recognizes a game (`screenStarved`) only runs
   on rungs of 15 fps and up, and only fires when the encoder drops most of
   what is captured. A game encoded comfortably at 15 fps, then capped at
   5 fps, was never recognized as moving - so it stayed hinted "detail" with
   `maintain-resolution`, the document setting.
4. Even a share that had been recognized as moving was walked down the same
   ladder, whose bottom rung is 5 fps: "moving" changed the encoder's
   preference but not the frame rate Automatic asked for.

## Fix

- **The two causes are told apart** (`troubleOf`, `Trouble`). "line" is the
  connection poor or lost, or a backup line queueing; "encoder" is the
  processor (`qualityLimitationReason: "cpu"` or a strained machine) or frames
  that stop. The encoder reporting "bandwidth" is still neither.
- **The processor alone never takes a screen below 15 fps**
  (`SCREEN_LADDER.encoderFloor`). Only the line goes lower, which a still page
  on a bad line still needs. At 15 fps the game watch keeps running.
- **A moving share walks its own ladder** (`SCREEN_MOTION_LADDER`): 30 fps on
  every rung, stepping 1080p 6 Mbps -> 1080p 5 Mbps -> 720p 2 Mbps (the media
  client's `ScreenSharePresets` h1080fps30 and h720fps30), with `motion` and
  `maintain-framerate`. When the game watch fires on Automatic, the capture
  and the allowance are moved onto that ladder at the same rung, so frames
  come back up if Automatic had taken them down. A rung somebody picked by
  hand stays as picked. Documents keep `maintain-resolution` (BUG-0036).
- **The publisher's rung almost never moves** (`TROUBLE_TO_DROP`,
  `troubleWeight`). What the encoder spends is decided per packet by the
  browser's bandwidth estimate - `maxBitrate` is only a ceiling the transport
  further constrains - and each viewer is sent the layer that viewer can take
  (simulcast/SVC chosen per viewer by the media server, `call-layer`, dynacast
  pausing layers nobody watches). So Automatic now moves the rung only for
  what those cannot absorb: the processor (weight 2, three readings in a row),
  a "poor" line for six readings in a row (weight 1, a minute and a half; a
  line poor half the time never drops), or a lost one (weight 3). One poor
  reading used to be a third of a drop.
- **Recovery is quick**: a climb takes 2 clean readings (30 s), back into a
  rung the line failed at 4 (`HEALTHY_TO_RETRY_LINE`, a minute), back into one
  the processor failed at 8 (`HEALTHY_TO_RETRY`, two minutes; was 4 and 12).
- **The bar names the rung actually sent**: the screen control describes the
  moving ladder once a share is on it (`screenLadder` from the call hook),
  instead of saying "720p, 5 fps" over a 720p30 picture.

Sources the rules are taken from:

- W3C MediaStreamTrack Content Hints, section 4.3: "motion" defaults to
  `maintain-framerate`, "detail" and "text" to `maintain-resolution`
  (https://www.w3.org/TR/mst-content-hint/).
- MDN, `RTCRtpSender.setParameters`: `maintain-framerate` "will degrade
  resolution to maintain framerate"; `maxBitrate` is further constrained by
  "the bandwidth available for the transport"
  (https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpSender/setParameters).
- LiveKit, advanced tracks: simulcast lets the server "dynamically forward the
  most suitable stream based on each recipient's bandwidth", and dynacast
  "pauses video layer publications when they aren't being consumed"
  (https://docs.livekit.io/home/client/tracks/advanced/).

Not adopted, and why:

- A higher starting bitrate: browsers expose no standard way to set the
  bandwidth estimator's start value; the known route is munging the SDP with
  a non-standard Chromium attribute, which is not done here.
- The hardware encoder on this call: the share is H.264 (the GPU's encoder)
  except on an end-to-end encrypted call, which keeps VP8 because the client's
  VP8 backup is not sent there. The reported call was encrypted, so the sharer
  ran two software VP8 encoders beside the game. Changing that needs a decision
  about viewers that cannot decode H.264.
- Viewer-side lighter copies under strain (`call-pressure`, `call-layer`) were
  reviewed and kept: they change only what that one viewer receives, which is
  the per-subscriber model the sources above describe.

## Verified

- `dashboard/apps/web/test/chat/call-quality.test.ts`, "a shared game on
  automatic (BUG-0264)": a busy processor holds a screen at 15 fps; a bad
  line still takes a still page to the bottom; one poor reading does not
  drop and a drop is one rung; the moving ladder keeps 30 fps and ends at 720p
  2 Mbps with `maintain-framerate`; line and processor are told apart; a
  line-failed rung is retried sooner than a processor-failed one. The first of
  those fails with the encoder floor removed. The walk's existing tests were
  updated to the new weights: a poor line takes six readings to drop, and a
  line poor half the time now holds its rung while a processor that fails
  half the time still comes down.
- 104 tests in `call-quality`, `stream-shape`, `call-layer` and
  `call-pressure` pass. The web typecheck shows no new errors in the changed
  files (the local dependency tree is older than main, so the full typecheck
  is left to CI).

## Not verified

- No live call was made with the fix. The sharer's own encoder stats (the
  rung actually reached, `qualityLimitationReason`, frames encoded) were not
  captured during the report, so step 2 is inferred from the code and the
  machine being busy, not observed.

## If it happens again

Collect from the sharer: whether the screen quality bar is on Automatic or a
rung, and `chrome://webrtc-internals` (or the desktop app's equivalent)
for the screen's outbound-rtp: `frameWidth`, `framesPerSecond`,
`qualityLimitationReason`, and media-source `framesPerSecond`.

## Related

- [BUG-0446](BUG-0446-screen-share-one-fps-over-relay.md): a relayed share at one frame a second.
