# BUG-0347: Joining a call showed only yourself until later

- Area: Calls
- Status: Reopened
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts`, `dashboard/apps/web/src/app/(app)/chat/call-roster-sync.ts`, `dashboard/apps/web/src/app/(app)/chat/call-expected.ts`, `dashboard/apps/web/src/app/(app)/chat/channel-view.tsx`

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

## Reopened 2026-12-15: answering still shows nobody, then yourself late

Reported again by the owner, in daily use: when somebody calls and the owner
answers, the caller does not appear, and even the owner's own tile only shows up
seconds later. Nothing is drawn ahead of the server.

### Why the first fix did not hold

It fixed the order roster reads were applied in, and nothing else. Three things
it left are what the owner keeps meeting:

- **Nothing is drawn until a round trip ends.** Answering from the card
  navigates to the conversation, which then waits for `startCall` before
  entering the call; the call view, the reader's own tile included, only mounts
  after that answer. Everybody else's tile waits on a second chain after it:
  the call stream opens, the "seated" frame arrives, `readCall` answers. The
  ring had named the caller from the first second and was thrown away; so was
  the room's line (`live.people`) when joining from the banner or the stage.
- **The read gate dropped good answers.** `readGate` applied only the read
  started *last*. A newer read that never answered (the 20 s step timeout, a
  dropped connection, a 5xx) threw away the older one that had answered with the
  caller in it, and `meeting` stayed empty until another roster frame. In a one
  to one call, once both are in, nothing else produces one.
- The re-reads added for people missing from the roster only run once the media
  connection is up, so they never helped the seconds before it.

### What was changed

- A session can be entered **pending** (`CallSession.pending`): answering from
  the card, from the stage, or joining from the banner or the header enters the
  call at once with the meeting already known, so the call view and the
  reader's own tile render immediately. `useCall` is not started until
  `startCall` has given the seat; a refusal lets the pending session go.
- Who is known to be there is carried in (`CallSession.expected`): the caller
  from the ring card (`noteAnswered`/`takeAnswered`) and from the in-conversation
  ring, plus the room's line. `expectedTiles` (`call-expected.ts`) draws them as
  tiles saying "Connecting...", handed over one by one as the roster lists them
  (by seat or account), and drops the rest only once a read started after this
  browser was seated has landed (`rosterSettled`), which is the server saying
  they are not in the call.
- The reader's own tile says "Connecting..." until the seat is given.
- `readGate` now lands any read newer than the last one applied, and a read of
  a previous call never lands on the next one.

### Verified

- `test/chat/call-expected.test.ts`: the caller is drawn with no roster, handed
  over by account or by seat, a group keeps only the unlisted, the reader is
  never drawn as somebody expected, ring and line naming the same person draw
  one tile, and a settled roster is the whole truth.
- `test/chat/call-roster-sync.test.ts`: a newer read that never answers no
  longer discards the older one that did; older reads still never overwrite a
  newer one.
- `test/e2e/chat-e2ee/calls.e2e.ts`, in the two-browser chat workflow against a
  real call server: A calls B, B answers from the card, both see both tiles
  within a second and the sound attaches after; a third person joining a group
  call sees everybody on arrival.

### Not verified

- Not exercised on the owner's own instance or over a slow link; the timing is
  measured on the CI runner, from the moment the conversation opens.

