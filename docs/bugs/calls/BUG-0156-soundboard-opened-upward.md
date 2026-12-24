# BUG-0156: The soundboard in a call opened upward, over the call

- Area: Chat calls
- Status: Fixed
- Reported: 2026-11-30 (owner: the soundboard has to open downward, like Discord)

## Seen

In a call docked at the top of a conversation, the soundboard picker opened
above its button, over the call's own tiles, instead of below it over the
conversation.

## Cause

`place()` in `apps/web/src/app/(app)/chat/soundboard-picker.tsx` chose above
whenever there were 240px above the button, and below only when there was
less room above than below.

## Changed

- `placeSoundboard()` opens the panel under its button, sliding sideways to
  stay in the window and capped to the room below (the grid scrolls inside).
  It flips above only when the room below cannot hold a usable grid (240px)
  and there is more room above, as for a call that fills the window with its
  controls at the bottom.
- The panel follows its button when anything scrolls under it.

## Verified

- `test/chat/soundboard/placement.test.ts`.
- Headless Chrome, the real `SoundboardButton` rendered and clicked: a button
  at 300px or 600px of a 900px window opens the panel below it (portaled on the
  body); one at 840px flips above; at 360px wide the panel narrows to 344px.

## Not verified

- A live call (no LiveKit on the development machine).
