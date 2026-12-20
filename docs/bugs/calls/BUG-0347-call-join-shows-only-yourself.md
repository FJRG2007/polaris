# BUG-0347: Joining a call showed only yourself until later

- Area: Calls
- Status: Fixed, watching
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts`, `dashboard/apps/web/src/app/(app)/chat/call-roster-sync.ts`

## What happened

Joining a call that other people were already in, one to one or in a group,
showed only the owner's own tile. The others appeared some time later. It had
happened several times.

## Cause

A tile is drawn from the call's roster alone; the media connection only fills
in its video and sound.

- `refresh` (`use-sfu-call.ts`, line 1007 before the fix) applied every roster
  read in the order it answered, not the order it was asked. Joining starts
  several reads at once: the "seated" frame of the call stream asks for one, and
  `follow()` asks for another right after opening the stream (line 2403 before
  the fix), which can be answered from before the seat existed. A read made
  before this browser was seated returns a view with only the reader in it, and
  when it answered last it replaced the full roster, so everybody else
  disappeared until the next roster frame.
- Nothing compared the people in the media room with the roster, so a person
  who was connected but missing from a roster read stayed hidden too.

## What was changed

- Only the newest roster read is applied; an older one answering late is
  dropped (`readGate` in `call-roster-sync.ts`).
- When the media room holds somebody the roster does not list, on connect and
  whenever somebody arrives, the roster is read again, then twice more at 1.5 s
  and 4 s while they are still missing (`missingFromRoster`). The checks stop
  when the call ends.

## Verified

- `test/chat/call-roster-sync.test.ts`: overlapping reads answered out of order
  keep the full roster, for a group call and a one to one call; the missing
  check finds one or several people, ignores the reader's own seat, and counts a
  seat still waiting in the lobby as not listed. It failed before the change
  (module missing) and passes after; `call-arrivals.test.ts` still passes.
- `tsc --noEmit` over the changed hook, the new module and its test: no errors
  in them.

## Not verified

- Not exercised in a real call or browser, with or without end-to-end
  encryption.

## If it happens again

Note whether the missing people appeared after a few seconds or only after
somebody else joined or left, and whether their tile was missing entirely or
present without video.
