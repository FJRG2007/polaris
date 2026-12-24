# BUG-0171: Somebody starting to type could move the messages and the conversation list

- Area: Chat (conversation, conversation list)
- Status: Fixed, watching
- Reported: 2026-12-01

## Seen

In the two-browser test, Demo pointed at a message to reply to it, Javier
started typing, and the hover bar showed on the row above: the pointer was no
longer over the message it had been aimed at. A person aiming at a message -
or at Delete on one - gets the wrong row the same way.

## Cause

Two places took more room once somebody was writing:

- The typing line between the messages and the box had a fixed `h-4` but no
  fixed line height, no `shrink-0` and no truncation, so its box could end up
  taller than the empty slot (an 11px line inherits a line height over 16px,
  and a flex item never shrinks below its content), and a long "A and B are
  typing" wrapped on a narrow screen.
- A row in the conversation list with no presence line under its name grew
  one for "typing..." / "Javier is typing", pushing every row below it down.

## Changed

- The typing line is its own component (`typing-line.tsx`) with one slot class
  for both states: `h-4 leading-4 shrink-0 overflow-hidden`, and the words are
  truncated with the full sentence in the title.
- In the conversation list, typing replaces a line that is there and never
  adds one; a row with no second line shows the dots beside the name (with the
  sentence as its accessible label), and a direct message's face keeps its own
  dots.
- Member list, conversation info: only the face's dots, which are absolutely
  positioned - no change needed.

## Verified

- `test/chat/typing-line-slot.test.tsx`: idle and busy slots carry the same
  fixed box, long names are truncated.
- Two-browser run: the new "typing: the other side's screen holds still" case
  measures the last messages and every conversation link on Demo's screen
  before and while Javier types.
