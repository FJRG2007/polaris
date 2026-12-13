# BUG-0384: The standalone apps' checks ran for every dashboard change

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-13, by the owner ("revisa que las CIs sean estrictamente necesarias")

## What happened

Dashboard CI's "standalone apps (extension, companion, Stream Deck, site)" job
ran on every push to main and every pull request that touched anything under
`dashboard/`, whatever the change was. A change to the web app alone, or to a
package only the web app uses (`dashboard/packages/auth`, say), installed the
whole workspace and typechecked, linted and tested four apps it could not
affect - about five minutes of a runner each time, in the same queue as the
publish.

## Why

The plan job's scope step set `apps=true` for any run without an explicit
scope. Every other job there is narrowed by what changed; this one was not.

## Fix

- `.github/scripts/affected-tests.mjs`: `scopes` now also answers
  `standalone`: whether the change reaches the standalone apps - their own
  folders, every `@polaris/*` workspace they depend on (read from the
  workspaces' `package.json`, transitively), the dashboard's root config, the
  files Dashboard CI's jobs run, or a lockfile change to what those workspaces
  install (`npm-lock-reaches.mjs`). A diff it cannot read answers true.
- `.github/workflows/dashboard-ci.yml`: the `apps` job runs only when that
  answer is true, or when a caller asks for the `apps` scope by name.
- `.github/scripts/affected-tests.test.mjs`: covers the dependency walk and
  each reason to run or not.

Checked on main's last merges: #1585 and #1577 (web app only) no longer start
it; #1581 (`packages/core`, which the extension and the site build) and #1580
(`packages/ui`) still do.
