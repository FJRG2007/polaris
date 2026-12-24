# BUG-0262: The soundboard said "Unmute to play sounds" to somebody already unmuted

- Area: Chat calls
- Status: Fixed, watching
- Reported: 2026-12-02 (owner, in a call with friends)

## Seen

In a call, with the microphone on, the soundboard button stayed disabled with
"Unmute to play sounds". Leaving the call and joining again fixed it.

## Cause

`SoundboardButton` (`chat/soundboard-picker.tsx`) asks the server for the
call's board as the call opens, and again only when the picker opens. The
board's `refusal` is computed from the seat's state in the database at that
moment, and as a call opens the microphone is usually still off, so the answer
was `muted`. The button combined its own live state with that answer
(`localRefusal(call) ?? board.refusal`), so after unmuting the stale `muted`
still disabled it - and a disabled button never opens the picker, which was the
only thing that would have asked again. Rejoining asked again while unmuted.

## Fix

The refusals that follow the seat's own controls - `muted`, `deafened` and
`moderated` - come only from the browser's live call state. The board's answer
is used only for what the browser cannot know (guest, standalone meeting, space
or conversation switched off, a denial). The server still refuses a play from a
seat that really is muted, so nothing is let through.

## Regression test

`dashboard/apps/web/test/chat/soundboard/stale-mute.test.tsx`
