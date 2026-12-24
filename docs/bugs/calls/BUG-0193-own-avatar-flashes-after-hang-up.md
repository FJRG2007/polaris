# BUG-0193: Your own avatar flashed in the call's list right after hanging up

- Area: Calls (web and desktop)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: after hanging up, my own avatar shows in that call's participant list for under a second; Discord takes you out at once)

## Seen

Pressing hang up took the call view away and drew the room from outside - the
rail, the members column, the preview over the channel - and for a moment
those lists still had the person who had just left in them, with their own
face, before they disappeared.

## Cause

Every list of who is in a voice room outside the call is a copy of the
server's last answer (`useVoiceRooms`, the channel's live call in
`channel-view.tsx`, the voice rooms linked in `message-list.tsx`). Hanging up
ended the call view in one render, but those copies only lost the reader when
the leave came back round as a frame or the next poll. A snapshot read before
the leave and answered after it (a slow poll, a reconnect) could also put the
reader back.

## Changed

- New `dashboard/apps/web/src/app/(app)/chat/call-departures.ts`: a small
  store of the calls this browser just left, per call and account, held for
  `DEPARTURE_HOLD_MS` (20 s, longer than a rail poll). `withoutDeparted`,
  `liveWithoutDeparted` and `roomsWithoutDeparted` drop the reader from those
  rooms while the note stands, so a stale snapshot or late frame cannot add
  them back.
- `call-session.tsx`: `leave` notes the departure in the same handler that
  ends the session, so the render that removes the call view is the render
  that removes the reader from the lists. Switching rooms notes the old room
  and clears the new one, being moved notes the old channel, and a call that
  ends because a moderator showed the reader out notes it too. A call taken
  over by another device of the same account is not noted - the reader is
  still in the room there.
- `call-seat.ts`: `leaveSeat` now says whether the server took the seat back;
  `use-sfu-call.ts` withdraws the note (`restoreLeft`) when it did not, so the
  reader is drawn in the room again. `use-sfu-call.ts` also exposes
  `displaced` on the call state and resets it per call.
- `voice-rooms.ts`, `channel-view.tsx`, `message-list.tsx` read through the
  store. The live call's count never drops below the faces left, since a
  frame's count can already leave the reader out.
- The desktop voice widget is cleared in the same commit as the hang-up (it
  follows the session); covered by a test.
- Tests: `dashboard/apps/web/test/chat/call-departures.test.ts`,
  `dashboard/apps/web/test/chat/call-leave-self-flash.test.tsx` (every render
  after the press, a stale answer, switching rooms, a moderator's removal,
  another device taking the seat, a refused leave, the desktop widget).

## Not verified

No real call with two people was made: the lists were checked render by
render in jsdom with the server's answers stubbed. If the same account joins
the room again from another device within 20 s of leaving it here, this
browser shows it in that room only once the note lapses.

## If it happens again

Note which list showed the reader (rail, members column, channel preview, a
room linked in a message, desktop widget), whether they had just switched
rooms or been moved, and whether the network dropped around the hang-up.
