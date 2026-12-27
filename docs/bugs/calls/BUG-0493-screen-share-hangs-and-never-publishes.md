# BUG-0493: Pressing Share "hung", and a remote share's video never reached the server

- Area: Calls; Desktop
- Status: Fixed, watching
- Reported: 2026-12-26 (owner, live call)
- Where: `chat/use-sfu-call.ts`, `chat/call-media.ts`, `chat/call-share-start.ts`, `clients/desktop/src/main/screen-share.ts`

It came back. Screen sharing has been fixed several times (BUG-0026, BUG-0161,
BUG-0397, BUG-0407, BUG-0446), each time for one slow or wrong step. None of
those fixes gave the whole start of a share a limit or a word on screen, so the
next step that stalled looked like the same bug again. BUG-0397's 8 s limit
covered the picker's listings only, not the listing the share request itself
makes.

## Seen

1. Polaris Desktop 0.1.213 on Windows: Share pressed, "it hung".
2. A remote participant: the share's sound was published, its video ended in the
   server's `supervisor error on publication ... publish time out`.

## Cause

What the logs show: the desktop's `perf.log` has no `main-stuck`, `ipc-slow`,
`unresponsive` or `render-gone` line around the report, and the processes
answered afterwards. So the main process was not frozen, unlike BUG-0397. The
log says nothing about where the share stopped, and **the exact step that stalled
that night is not known**.

What the code did:

- Nothing between the press and a shared picture had a limit, and the button did
  not change until every step had finished. A step that never answered
  (`getDisplayMedia`, `publishTrack`, the main process's own `getSources`) was a
  press that did nothing, for good.
- In the desktop app a refused or failed capture arrived as `NotAllowedError`,
  which was taken for "the reader canceled" and shown as nothing.
- Stopping while the share was still going up was undone when it finished: the
  button came back on for a share that was gone.
- "publish time out" is the server waiting for media that never comes
  (inferred from LiveKit's publication supervisor). The page was never told, and
  kept showing itself as sharing. Why no video arrived from that participant is
  **not confirmed**: a path that drops video (the audio's small packets pass),
  an encoder that produced nothing, or frames dropped by call encryption would
  all look like this.

The `Video_Capture` crash of 2026-12-22 is Chromium's camera service, not the
screen capturer, and is not tied to this.

## Fix

- Every step has a limit (`call-share-start.ts`); what fails says so on screen
  and in the console, which reaches `perf.log`.
- A second press while a share is starting cancels it.
- A published share is watched for 12 s for the server's receiver report. Without
  one it is published again at 720p, 15 fps, 1.2 Mbit/s, one VP8 copy; still
  without one, it is stopped with the reason. A connection already rated poor
  starts at that size.
- Desktop: the share request's listing waits its turn and gives up after 8 s;
  `perf.log` gets a `share` line when a share is asked for and when it is
  answered.

## Tests

`test/chat/call-share-start.test.ts`, `test/chat/call-share-desktop.test.ts`,
`clients/desktop/test/main/screen-share-hang.test.ts`.

## Not verified

No real call, no desktop app, no slow path. The hook's own handling (cancel,
republish smaller, stop with words) has no test.

## If it happens again

In the sharer's `perf.log`: `share step=asked` with no `step=answered` is the main
process; `screen share step=capture|handover|publish` names the page's step;
`step=media result=no-frames` is capture or encoder; `result=not-received` is the
path to the server.
