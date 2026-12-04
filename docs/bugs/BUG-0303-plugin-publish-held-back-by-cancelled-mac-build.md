# BUG-0303: a cancelled Mac build held back the device plugin release for hours

- **Area:** CI
- **Status:** Open
- **Reported:** 2026-12-04, by the owner ("I don't see the button to import from the official Hercules driver")

## What happened

Hercules Stream 100 plugin 0.1.36 (Stream Control import, second page of
knobs, Discord buttons) landed on main with #1348 at 16:41. The owner's
desktop still had 0.1.33 at 22:10, and the published catalog still said
0.1.33, so the import button the release notes promised did not exist on
his machine.

The `Device plugins` run for that push (run 47378856714) built the
plugin's native module on every target except `darwin-arm64`, which GitHub
cancelled while waiting for a macOS runner. `publish` needs every `native`
job, so it was skipped, and nothing told anyone: the run is just marked
failed. The run for the push before it (47362181828) had ended the same way.

Rerunning the failed jobs at 21:58 built `darwin-arm64` and published 0.1.36
(catalog updated 21:09 UTC).

## Why

GitHub's hosted macOS arm64 capacity: the same cancellations hit the
desktop releases the same day (0.1.183, 0.1.185 and 0.1.186 each needed their
Mac jobs rerun). Publishing a catalog without the Mac build is not an option:
it would offer Mac users a version they cannot install.

## What to do when it happens

After a plugin version bump lands, check the `Device plugins` run on main
reaches `publish`; a cancelled `native` job is rerun with
`gh run rerun <id> --failed`. Collect the run id and which target was
cancelled.
