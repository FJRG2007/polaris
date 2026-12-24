# BUG-0330: A server that updated before its build's manifest was published warned that its pages were changed

- Area: Code integrity (browser extension, desktop app, publish workflow)
- Status: Fixed
- Reported: 2026-12-07, by the owner
- Where: `.github/workflows/dashboard-publish.yml` (`integrity`, `tag`), `dashboard/packages/core/src/integrity.ts` (`createIntegrityChecker`)

## What happened

Right after an update the owner's page showed "This Polaris page was changed",
listing three chunks (`41795.fce105f44e542aba.js`, `47425.58c0040f8048758d.js`,
`8043.3acd60e294d3f3b4.js`), and its password fields were locked.

## What was ruled out

The server was not changed. On the live host the three files hash to exactly
the digests in the signed manifest of the build it runs (`8089cd2010475a53`,
from commit `25c7f4cbef`): for example `41795.fce105f44e542aba.js` is
`cf08c737...4d21`, which is `sha256-zwjHNxwJ+3kllh7HYhMBXM0bYLa/PH5LeD6bKBEITSE=`
in `manifests/8089cd2010475a53.json`.

## Cause

Two parts:

1. The publish workflow tagged `:latest` before the `integrity` job signed and
   published the build's manifest. The container started at 11:54:50 UTC; the
   manifest reached the `integrity` branch at 11:57:17. A page that loaded the new
   build's chunks in those minutes (a tab of the previous build lazy-loading code,
   or a page of the new build) was judged against a build with no manifest. Files
   only the new build has could not be vouched for by any recent build, so the
   page read as changed (the BUG-0282 rule needs the new build's manifest to
   exist).
2. The checker kept GitHub's 404 for that build for the life of the extension
   worker or the desktop window, so the warning stayed even after the manifest
   was published, until the browser restarted.

## Fix

- `integrity` no longer waits for `tag`; `tag` waits for `integrity`, and the
  dashboard is tagged only once its manifest is published. A dashboard held back
  for a missing manifest turns the run red. Guarded by
  `dashboard/scripts/test/integrity-publish-order.test.mjs`.
- A 404 for a manifest is believed for a minute (`MISSING_MANIFEST_TTL_MS`), then
  asked again. Covered in `packages/core/test/integrity-checker.test.ts`.
  Extension 0.1.388 and desktop 0.1.192 carry it.

## Not covered

A page already showing the warning keeps it until reloaded once the client has
the fix (or, today, until the browser restarts). The check itself was not run
against a live update here.
