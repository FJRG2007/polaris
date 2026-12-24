# BUG-0261: A message's edit history was read and drawn whole

- Area: Chat
- Status: Fixed, watching
- Reported: 2026-12-02 (owner)

## Seen

The owner's requirement: Polaris must not blow up or be slow to load even when
one message has a million edits, with nothing changing visually. Opening "Edit
history" on a message edited many times (an agent streaming into its own
message edits it on every update) read every earlier version in one answer,
opened every sealed version on the device before drawing anything, and drew
every row.

## Cause

- `editHistory()` (`dashboard/apps/web/src/lib/chat/messages.ts`) ran
  `chatMessageEdit.findMany` with no `take`, ciphertext columns included, and
  sent the whole list back through `/api/chat/edit-history`.
- `EditHistoryDialog` (`dashboard/apps/web/src/app/(app)/chat/edit-history-dialog.tsx`)
  passed the whole list to `openedHistory()`, which opened every sealed version
  up front, then rendered every version.
- The same shape on every page of a conversation: `decorateMessages()` read one
  row per person per reaction on the page's messages, and `pollsFor()`
  (`dashboard/apps/web/src/lib/chat/polls.ts`) read every vote and every sealed
  ballot of every poll on the page, only to count them.

## Changed

- `editHistory()` reads one page of 30, newest first, keyed on
  `(replacedAt, id)` so equal timestamps neither repeat nor drop at a page
  boundary, and answers `nextCursor` when there is more. Every page runs the
  same checks as the first: channel access, readable history, age gate, unlock,
  the `keepEditHistory` rule and the deleted message. The cursor is validated
  with `editHistoryCursorSchema` (Zod) in the action; a malformed one is refused
  with `errors.historyPageInvalid` instead of restarting from the top.
- The answer stays backward compatible: `versions` and `kept` as before, plus an
  optional `nextCursor` and an `id` on each version. A screen that never sends a
  cursor gets the newest page.
- New index `ChatMessageEdit(messageId, replacedAt, id)`
  (migration `20290202000100_chat_edit_history_pages`, only adds).
- The dialog draws a virtualized list (`@tanstack/react-virtual`, as the members
  list does), asks for the next page when the end comes into view, opens sealed
  versions per page as each arrives, shows a skeleton row while a page loads and
  an inline error with "Try again" when one fails, and aborts what is in flight
  when it closes. Rows, the "Now" card, the "Until ..." lines and the empty and
  not-kept states are drawn as before.
- Reactions are counted by the database (`groupBy` on message and emoji) plus
  the reader's own presses; poll tallies are a `groupBy` per answer, the
  reader's own votes and ballots, and one `COUNT(DISTINCT)` per poll for the
  number of voters.

## Checked and left as they were

- The edit itself (`edit()`, `editSealed()`, agent message updates): one insert
  per edit, nothing counted. The "edited" marker is `editedAt`, a column on the
  message.
- Pins (capped at `MAX_PINS`), poll voter names (`MAX_POLL_VOTERS_LISTED` and a
  count), sealed ballots and sealed reactions (already paged), read receipts
  (capped by the group member limit and `MAX_CHAT_RECEIPTS`), view-once opens
  (`_count` and one row).
- Thread replies (`readThread()`) are still read whole. That is a documented
  decision in the code ("Not paged"), and paging it means reworking the thread
  panel and its live updates; it is left for the owner to decide.
- The legacy E2EE migration reads a message's edits whole, once per message,
  as part of a one-off conversion that has to rewrite each of them anyway.

## Verified

- `test/chat/edit-history/edit-history-pages.test.ts`: order, ties across page
  boundaries, one page read out of 1,000,000 seeded edits, every check repeated
  on later pages, cursor validation.
- `test/chat/edit-history/edit-history-dialog.test.tsx`: the next page on
  scroll, the skeleton row, the failed page and its retry, sealed pages opened
  one at a time, the abort on close, the empty and not-kept states.
- Not run against a real PostgreSQL (none on the development machine): the
  migration, the index plan and the `COUNT(DISTINCT)` query are exercised only
  through mocks here.
