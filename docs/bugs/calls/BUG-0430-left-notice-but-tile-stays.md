# BUG-0430: A call said somebody left, and went on drawing them

- Area: Calls
- Status: Fixed, watching
- Reported: 2026-12-20, by the owner
- Where: `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts`, `dashboard/apps/web/src/app/(app)/chat/call-room.tsx`

## What happened

In a call, the notice said Arnau had left, but his tile stayed on the call as
if he were still in it.

## Cause

Two sources say who is in a call. The "left" notice comes from the call server
the moment it drops somebody (`fromMediaLeft` in `call-arrivals.ts`). The tiles
are drawn from the roster, which keeps the seat until it is swept, up to
`SWEEP_AFTER_MS` (120 s) after the browser went quiet. A browser closed without
saying goodbye (a crash, a lost connection, a laptop shut) was announced as gone
and drawn as present for up to two minutes.

## What was changed

- The hook exposes `departed`: the seats the call server saw leave that the
  roster still lists, the same record the notice is decided from.
- The call screen leaves those seats out of the people it draws. When the call
  server has them again, they are drawn again, with the "joined" notice.

## Verified

- `test/chat/call-speaking-ring.test.tsx`: a seat in `departed` is not drawn
  while the roster lists it, and is drawn once it is not.

## Not verified

- Not exercised in a real call.
- The line over the conversation and the voice room list, outside the call,
  still come from the server's roster and keep the person until the sweep.
