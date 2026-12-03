# BUG-0286: the device plugins were never published, because the Mac Intel job never started

- **Area:** CI; Plugins
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, the owner went days without a Hercules Stream 100 update
- **Fixed in:** this change

## What happened

The last plugin catalog on the `device-plugins` release is from 2026-11-30
(Hercules 0.1.30). Every main run since then (2f0b3947ce for #1332, and its
rerun) built five native modules, while the `darwin-x64` job sat queued about
15 minutes and was cancelled with no log. `publish` needs every `native` job, so
it was skipped, and no desktop app was offered 0.1.31.

## Why

Both macOS modules had a job of their own on `macos-latest`. The arm64 one got
a runner; the second macOS job did not, and was cancelled before it started.
The x64 module is cross-compiled on the arm64 runner anyway.

## Fix

One macOS job builds both targets (`also_target` in the matrix of
`.github/workflows/device-plugins.yml`) and stages both platform folders in its
artifact. The catalog still carries a `darwin-x64` module.
