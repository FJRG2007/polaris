---
id: BUG-0352
title: A shared Minecraft window freezes for the viewers, on the menu for example, while the game goes on
status: fixed-watching
area: calls / screen share
location: dashboard/apps/web/src/app/(app)/chat/call-share-heal.ts
related:
  - dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts
  - dashboard/apps/web/test/chat/call-share-heal.test.ts
  - docs/bugs/calls/BUG-0161-shared-game-freezes.md
  - docs/bugs/calls/BUG-0264-shared-game-walked-to-5-fps.md
  - docs/bugs/calls/BUG-0332-stage-screen-share-sent-the-15-fps-copy.md
  - docs/bugs/calls/BUG-0026-screen-share-larger-than-4k-freezes.md
reported: 2026-12-08
fixed: 2026-12-08
fix_commit: "fix(calls): a shared screen stuck mid-stream is taken again, and the sharer logs how its share is doing"
---

## What was seen

The owner shared Minecraft (CurseForge, Java, NeoForge 1.21.1, `javaw.exe`,
LWJGL/OpenGL) in a call. The viewers' picture froze, for example on the menu,
while the game went on. It happened from the browser and from Polaris Desktop.

## Is it BUG-0161 again?

Not the same cause. BUG-0161 was the encoder dropping almost every frame of a
high-motion share held at full resolution. That is still handled by its
starvation watch. BUG-0264 (Automatic walked down to 5 fps), BUG-0332 (the
stage subscribed to the 15 fps copy) and BUG-0026 (captures larger than 4K) do
not match what was seen either. In those, the picture keeps moving slowly, or
never arrives at all. Here the picture moved, then stuck on one frame and stayed
there.

## Server evidence (LiveKit on lirio-0, 2026-12-07 22:00 to 2026-12-08 02:01 UTC)

- A 2560x1440 VP8 share (`TR_VSrqYNKnTJzfJn`, 23:34:09) with two layers, 720p
  at 1.5 Mbps and 1440p at 8 Mbps. The sharer's connection resumed at 23:40:37.
  It went `PEER_CONNECTION_DISCONNECTED` at 23:45:53, and the subscribers hit
  `notFoundTimeout` at 23:45:50.
- Later shares (`TR_VS2HVJQnM9JgCa` at 01:53:42 at 1080p, `TR_VSZxKP6tN97Lf9` at
  01:57:32 at 1440p) came with `remote bwe: channel congestion detected` at
  01:54:06 and 01:56:13. The probe measured about 1.25-1.47 Mbps, against the
  8 Mbps of the top layer. The connection resumed at 01:54:09 and 01:56:17.
- Which of these shares was Minecraft is not recorded in the logs.

## Cause A (confirmed in code, fixed): a picture stuck mid-stream was never healed

`watchShare` in `call-share-heal.ts` used to return `wait` for any subscription
that had already decoded a frame (`if (previous.decoded || previous.gaveUp)`,
line 117 before this fix). That rule exists so that a still document, which
legitimately sends nothing, is not resubscribed every few seconds. It also
covered a different case. On congestion or a resume, a viewer's decoder can lose
a frame. It then keeps receiving frames it cannot decode while it waits for a
keyframe that does not come. The viewer holds the last good picture, often the
menu the game was on, while the game goes on.

A resume keeps the publication's sid, so `republishAfterReconnect` correctly
does not republish on the sharer's side. Nothing on either end recovered the
viewer.

## Fix

`watchShare` (`call-share-heal.ts`, lines 151-165) now also judges a
subscription that has decoded before. If whole frames keep arriving
(`framesReceived` climbs) while `framesDecoded` stands still, that is a stuck
picture. After `SHARE_STALL_MS` the viewer lets go of the screen and takes it
again, which makes the server send a keyframe. Each further try waits one more
step, and after `SHARE_RESUBSCRIBE_TRIES` the viewer is told, the same way as
for a share that never arrives.

`framesReceived` is used rather than packets, because probe padding raises the
packet count with no frames in it. A still document receives nothing, so it is
never treated as stuck. `use-sfu-call.ts` passes `framesReceived` to
`watchShare` and logs `call: a shared screen is not decoding; taking it again`
with the decoded and received counts and the tries.

## Cause B (unlikely): a false "paused" verdict

`call-share-pause` marks a share paused only from the sharer's own capture
counts, and the viewer still renders the last frame. Nothing in the logs or the
code points at it.

## Cause C (not confirmed, diagnostics only): the capture of a GL window

A window drawn by the GPU (OpenGL through LWJGL) may be captured only when the
compositor hands over a new frame, or not at all. That depends on which capture
backend the browser uses for that window. OBS documents that BitBlt window
capture cannot capture GPU-drawn windows, and that Windows Graphics Capture or
Game Capture is needed (https://obsproject.com/kb/window-capture-sources).
Discord sidesteps this with its own game-capture hook rather than plain window
capture. A browser cannot do that.

This cannot be confirmed without a live share, so the sharer's browser now logs
its share health every `SHARE_HEALTH_EVERY_MS` (15 s) in `use-sfu-call.ts`, as
`call: share health`. The entry carries the surface, the captured width, the
captured and sent frames per second, and `qualityLimitationReason`.
`shareHealth` flags `unsent` (frames captured, none sent) and `slow-capture` (a
window captured at under `SHARE_SLOW_CAPTURE_FPS` frames per second) as a
warning. The next report tells the three stalls apart:

- A low captured rate on a window is the capture.
- Frames captured and none sent is the sender.
- Both rates healthy on the sharer, with the viewer logging a stuck picture,
  is the network, which is cause A.

## Not verified

- No live share was exercised. The fix is covered by unit tests of
  `watchShare` and `shareHealth` only.
- The capture backend Chrome and Electron use for `javaw.exe` is unknown.
- The Polaris Desktop path was not run.
