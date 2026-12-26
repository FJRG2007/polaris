# BUG-0347: Joining a call showed only yourself until later

- Area: Calls
- Status: Fixed again 2026-12-24 after it was reported still happening, watching
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts`, `dashboard/apps/web/src/app/(app)/chat/call-roster-sync.ts`, `dashboard/apps/web/src/app/(app)/chat/call-known-roster.ts`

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

## Reopened 2026-12-24

The owner still saw only their own tile on joining.

### Cause

- The call screen started from nothing. The hook's `meeting` is null from the
  press until a roster read answers, and the reader's own tile is drawn without
  it, so every join drew "only me" for at least a round trip - although the
  chat page had just drawn the people in the call (the preview, the voice room,
  the rail). The first fix only dealt with the order of the reads.
- The first fix could also delay that answer further: `readGate` applied a read
  only if no newer one had been asked. Joining asks again on every roster frame,
  so while frames kept arriving faster than a read answers, none was applied.
- Nothing was drawn until `startCall` answered, the reader's own tile included:
  answering from the card navigated to the conversation and then waited.
- The call screen is fetched apart (BUG-0238), and drew nothing while loading.

- Answering could be refused outright. It goes through `startCall`, which asked
  whether the reader may ring the other person of a one-to-one, so whoever was
  called by somebody who does not take calls from them (not a friend) got "This
  person does not take calls from you" and no call. Found by the two-browser
  test.

- While the call screen loaded, its stand-in drew only what the conversation had
  listed, not the roster the call had already read, so a caller on a slow load
  did not see the person who answered until the screen arrived.

### What was changed

- `CallRoomFallback` draws the call's own roster as it arrives.
- `startCallAction` no longer asks `mayRing` when the other person holds a seat
  in the call running there (`onLiveCall`): answering rings nobody.
- What the live call and voice presence reads answer is kept by conversation
  (`call-known-roster.ts`). On joining, `useSfuCall` hands it out as the roster
  in the same render as the reader's tile, until the real roster of that call
  arrives. It leaves the reader's own seat out and grants nothing (no host, no
  moderation). It is dropped when the call is said to have emptied. Answering
  from the ring card adds the caller to it (`noteCaller`).
- `readGate` applies any answer newer than the one on screen, and refuses reads
  asked about the previous call.
- A session can be entered pending (`CallSession.pending`): answering, or joining
  a running call, draws the call at once, `useCall` opens nothing until
  `startCall` has given the seat, and a refusal lets the pending session go. The
  reader's own tile says "Connecting..." meanwhile.
- While the call screen loads, `CallRoomFallback` draws the known people, and the
  screen is fetched as soon as a call is running in the conversation.

### Verified

- `test/chat/call-known-roster.test.ts`, `test/chat/call-roster-sync.test.ts`,
  `test/chat/call-answer-allowed.test.ts` and
  `test/chat/call-room-fallback.test.tsx`.
- `test/e2e/chat-e2ee/call-join.e2e.ts`, in the two-browser chat workflow against a
  real call server: answering from the card and joining a running group call.

### Not verified

- Not exercised on the owner's own instance or over a slow link.
- Joins from a screen that never read who is in the call (moving a call from
  another device, bringing one back after a reload, a meeting link) still wait
  for the first roster read.
