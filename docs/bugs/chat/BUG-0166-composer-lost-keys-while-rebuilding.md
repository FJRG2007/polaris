# BUG-0166: Words typed right after pressing Edit, or right after sending, could go nowhere

- Area: Chat (composer)
- Status: Fixed, watching
- Reported: 2026-11-30

## Seen

In the two-browser test's edit case the box opened with the message's words,
the new words typed straight after pressing Edit never appeared, and Save
stayed disabled. The same window exists for a person: Edit from the menu or
the up arrow, then typing at once, and typing the next message right after
Enter.

## Cause

The composer cleared itself, and put a message in for editing, by rebuilding
the editor under a new React key (`generation`, `composer.tsx`). The old
editor - the one with the caret - was thrown away, and the new one is built a
frame or more later (`immediatelyRender: false`), then given the caret on a
timer. Keys pressed in between landed on the page, not in a box.

## Changed

- `RichTextEditor` takes `resetAt`: bumping it replaces the document with
  `value` on the same editor (a fresh ProseMirror state on the same view), so
  the undo history still starts over but the caret never leaves, and it goes
  to the end of what is there.
- The composer passes `generation` as `resetAt` instead of as the key.
- The two-browser test reads the message's words in the box before typing,
  and the typed words before pressing Enter.

## Verified

- `test/rich-text/reset-in-place.test.tsx`: the words are replaced on the
  same, still focused editor, Enter sends the new words, and a value change
  without a reset leaves a focused box alone.
- Composer suites under `test/chat/` still pass.
- Two-browser run (`.github/workflows/chat-e2ee-e2e.yml`): see the PR.
