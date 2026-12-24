# BUG-0277: Every dashboard CI run failed on the terminal release order test after #1322

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-03 (seen on #1310's "typecheck, lint, test")
- **Fixed in:** 362064793d

## What happened

#1322 moved the terminal release's publish step out of the `publish` job into
`.github/scripts/terminal-publish.sh`, run by each platform job in
`when-complete` mode and by the last job in `final` mode.
`dashboard/scripts/test/release-publish-order.test.mjs` still looked for the
installer names and `gh release edit` inside the `publish` job, so
"PolarisTerminalSetup.exe is checked before publishing" failed in every
dashboard CI run from then on, on main and on every pull request brought up to
date with it.

## Why it was not caught

#1322 changed only workflow and script files, and the change filters skipped
the dashboard job that runs `npm run test:scripts`. The test reads workflow
files, so a workflow change is exactly what it checks.

## Fix

The test asserts the same order against the script: every installer checked
before the publish request, a platform job only in `when-complete` mode,
`final` failing on a missing installer unless `publish_partial`, and the
release never made the repository's Latest.

Follow-up for the CI filters (#1323 and the affected-tests work): a change
under `.github/workflows/` or `.github/scripts/` must run
`dashboard/scripts/test`.
