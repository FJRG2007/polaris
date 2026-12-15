# BUG-0399: Notes froze when deleting the note that was open

- Area: Notes
- Status: Fixed
- Reported: 2026-12-15 (owner)
- Where: `dashboard/apps/web/src/app/(app)/notes/notes-view.tsx` (`removeNote`,
  the autosave), `actions.ts` (`saveNoteTextAction`), `offline-writes.ts`
  (`deliverNoteText`), `note-tree.tsx` (`onDeleteNote`)

## Seen

Deleting a note, most often the one being written in, left the screen
unresponsive for seconds: the confirmation stayed up and pressing its button
again did nothing visible. Sometimes the deleted note later showed as not saved.

## Cause

Three things on the same path, read from the code and held by the regression
test below.

1. Every autosave revalidated `/notes`, so the answer to each save rendered
   every shelf again. The screen then also called `router.refresh()` twice for
   the same save (once from `useNoteWrites`, once from its own subscription).
   The router runs server actions and refreshes through one queue
   (`dashboard/docs/bugs/the-chat-list-stayed-a-skeleton-until-reload.md`), so
   while somebody typed, a delete waited behind
   a line of full-page renders. The confirmation showed no progress in the
   meantime.
2. The confirmation was drawn inside the open note. The delete's answer took the
   note away, so the dialog was unmounted while it was still open, instead of
   closing.
3. Deleting the open note did not let go of its unsaved words. The pending
   autosave and the "leaving this note" save both sent the text after the delete,
   the server answered "note gone", and the write stayed on the device as failed.

## Fix

- `saveNoteTextAction` no longer revalidates on a plain save. It still does when
  it keeps a conflict copy, because that adds a note to the tree. The screen
  only refreshes for writes that change the tree, never for a note's text. The
  "Saved" time and the tree's title come from the save's own answer.
- The next save's base version also comes from this page's last answer
  (`answered` in `offline-writes.ts`), because the page is no longer fetched
  again after each save.
- `removeNote` is the single way to delete a note: from its button, the tree
  menu or the Delete key. For the open note, it marks the note as leaving
  (the autosave and the unload save skip it), drops its waiting text
  (`forgetWrites`), closes the dialog and leaves the address before the server
  answers. If the delete is refused, the note opens again with the reason.
- The confirmation lives outside the open note.

Regression: `dashboard/apps/web/test/notes/note-delete-freeze.test.tsx`.
