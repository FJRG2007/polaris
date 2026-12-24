# BUG-0394: Deleted Polar chats and Code sessions come back, and a Claude chat could not be deleted

- Area: Polar
- Status: Fixed, watching
- Reported: 2026-12-14 (owner)
- Where: `dashboard/apps/web/src/lib/polar/threads.ts` (`ensurePolarThread`),
  `dashboard/apps/web/src/components/polar/use-polar-sidebar.ts`,
  `dashboard/apps/web/src/lib/polar/code.ts` (`polarCodeEdit`),
  `dashboard/apps/web/src/components/polar/polar-threads.tsx`

## Seen

- A deleted chat reappeared in the list, with all its messages.
- A deleted Code session reappeared.
- A Claude chat in Code offered no way to delete it ("Stop it to delete").

## Cause

- The chat route makes a thread it does not find, and the client sends the
  whole history with every turn. A chat deleted in one tab or device and still
  open in another (or with a queued message, a goal turn or a retry pending)
  was made again, whole, by the next turn sent from it.
- The sidebar merged list reads that were sent before a delete landed, so a
  deleted row could come back until the next full reload.
- A Code session counts as live until it is stopped, and one idle at its
  prompt - every Claude or Codex session driven from Chat between turns - is
  live. Deleting one was refused on the server and disabled in the menu, so
  the row came back after every attempt.

## Changed

- A turn whose history already holds an answer no longer creates a missing
  thread; it is answered as not found.
- The sidebar keeps the chats deleted from the tab out of every later read.
- Deleting a live Code session stops it and then takes it out of the list; its
  work is kept, same as a plain Stop. The menu, the selection bar and the
  confirmation say "Stop and delete". Stopping a live session needs the right
  to manage: without it, a live row offers no delete, and a selection that
  mixes live and finished rows deletes only the finished ones, with a message
  naming how many still-running rows it left and why. The answer does not wait
  on the whole teardown - it reads back once the stop is recorded (`polarCodeEdit`,
  capped at `STOP_ANSWER_MS`) and takes the session out of the list then, while
  the machine's own teardown finishes after.

## Verified

- Regression tests: `test/polar/temporary.test.ts`,
  `test/polar/code-list-selection.test.tsx`, `test/polar/code-actions.test.ts`.
- Not checked in a rendered browser across two tabs.

## If it happens again

Whether the chat came back with its messages (a turn recreated it) or as a row
only (a list read), and which tab or device was still open on it.
