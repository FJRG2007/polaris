# BUG-0341: Somebody joining a call was not heard if their seat was already open

- Area: Calls
- Status: Fixed, watching
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/app/(app)/chat/call-arrivals.ts`, `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts`

## What happened

A person joined a call the owner was already in, and the owner heard no join
chime. The chime had played on earlier calls.

## Cause

`fromMediaJoined` (`call-arrivals.ts`, line 107 before the fix) only announced a
seat that had left and come back. A seat that was already in the call's roster
when this browser joined, but whose person had not reached the call server yet,
was counted as present and stayed silent. When that person really connected,
the server reused the open seat without publishing a roster change, so the only
event was the call server's own connect, and that one was ignored for a present
seat. No chime played and no "joined" toast showed.

A seat is open before its person connects when they opened the call, or rejoin
it, a moment before the media connection is made, or when it is left from a page
that closed without leaving.

## What was changed

- Every seat in the first roster this browser sees starts as unannounced. The
  first real connect of an unannounced seat plays the chime and shows the toast,
  once.
- Seats that are already on the call server when this browser joins are taken
  off that list silently, so a full reconnect, which replays a connect for
  everybody in the room, does not announce people who were there all along.
- The join and leave chimes still share one 1 s beat; that is unchanged.

## Verified

- `test/chat/call-arrivals.test.ts`: the new test for a seat that was open
  before its person connected failed before the change (`expected [] to deeply
  equal ['Ana']`) and passes after; tests for no double announcement, a seat
  that leaves and returns, and the reconnect replay pass. `call-cues.test.ts`
  passes.
- `tsc --noEmit` over the changed module and its test.

## Not verified

- Not exercised in a real call or browser.
- The leave chime for a seat that never connected: when the server sweeps it,
  this browser still announces it as having left. Left as it was.
- Several call hooks sharing one stale cue context was considered and not
  confirmed.

## If it happens again

Note whether the person who joined had the call open on another device or tab,
or had just reloaded, and whether the "joined" toast showed without the chime
(the cue) or neither showed (presence).
