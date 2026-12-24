# BUG-0092: Polar answers as if it read a file it was never given

- Area: Polar
- Status: Fixed, watching
- File: dashboard/apps/web/src/lib/polar/attachments.ts (`inlinePolarFiles`)
- Date: 2026-11-29

## What happened

A message can carry six files of up to 10 MB each, but one turn hands the
model at most 24 MB of files. Attaching three or more large files, or one whose
storage (a NAS that is away) could not be read, sent the turn without them. The
model answered as if it had looked at everything; nothing said a file was left
out.

## Cause

`inlinePolarFiles` skipped a file over the remaining budget, or one whose bytes
could not be read, with a bare `continue`. Only a file of a kind the model
cannot read was reported back through `unreadable`, so the chat route only
stopped the turn for that case.

## Fix

Every file of the newest message that does not go is reported with its reason
(`type`, `missing`, `budget`). The route stops the turn with a stored
`file_unreadable` failure that now carries the reason, and the panel says which
file and why: storage that could not be read offers Try again, a file over the
turn's size asks for a message of its own. Failures stored before this have no
reason and read as before. A file id that is not the person's still reads as a
file that does not exist.

## Test

test/polar/attachments.test.ts, "names a just-attached file the turn has no
room for instead of dropping it unseen" and "names a just-attached file whose
storage cannot be read" (both failed before the fix); test/polar/panel.test.tsx,
the two new failure-notice cases.
