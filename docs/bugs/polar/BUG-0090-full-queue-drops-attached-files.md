# BUG-0090: A message sent into a full queue loses its files and quote

- Area: Polar
- Status: Fixed, watching
- File: dashboard/apps/web/src/components/polar/polar-panel.tsx (`submit`)
- Date: 2026-11-29

## What happened

While Polar is answering, a message typed and sent waits in a queue of at most
20. Sending one more says the queue is full and puts the typed words back in
the box, but the attached files and the quote were already cleared, their
local previews released. The person had to attach them again.

## Cause

`submit()` emptied the composer (`setInput("")`, `setQuote(null)`,
`clearFiles()`) before it asked `chatSendRoute()` where the message goes, and
the "full" branch only restored the text.

## Fix

The route is decided first; on "full" the composer is left untouched and only
the toast is shown.

## Test

test/polar/attachments-ui.test.tsx, "a full queue keeps the files on the
composer when the message cannot wait" (failed before the fix).
