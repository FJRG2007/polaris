# BUG-0291: a pull request's selected web tests failed before any test ran

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-04, found by the integrator on #1342
- **Fixed in:** this change

## What happened

`web tests (1/1)` failed on #1342 with `@polaris/core's build is older than its
source`, thrown by the tests' global setup before a single test loaded. The pull
request does not touch core.

## Why

Since the web tests run only the files a change reaches (3cf86c2b72), a run in
`selected` mode starts vitest directly instead of through `npm run`, so a few
thousand paths do not overflow one shell argument. The global setup
(`apps/web/test/setup/core-build.ts`) rebuilds a missing or stale core through
npm, which it finds in `npm_execpath` - set only when npm starts the tests. On a
fresh runner core has no build at all, so every `selected` run failed. `full`
runs go through npm and were unaffected.

## Fix

The `selected` branch of the step builds `@polaris/core` before it starts
vitest.

## Still open

Nothing, once a pull request with selected tests shows them running green.
