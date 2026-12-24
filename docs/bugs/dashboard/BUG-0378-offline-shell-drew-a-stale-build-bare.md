# BUG-0378: Opening offline drew a page from a trimmed build as a bare icon, and the no-internet notice outlived the outage

- Area: Dashboard
- Status: Fixed, watching
- Reported: 2026-12-11
- Where: `dashboard/apps/web/public/sw.js`, `dashboard/apps/web/src/lib/host-internet.ts`,
  `dashboard/apps/web/src/lib/offline/outbound-lookup.ts`

## What happened

Opened with no network, the app answers a kept page from the service
worker's offline shell. A page kept from an older build names scripts and
styles (content-hashed `/_next/static/...` files) that a newer build's
`trimStatic` had since evicted from the cache; the browser drew the page
with none of them, which looks like a bare, unstyled icon that responds to
nothing - worse than the offline page it was meant to avoid.

Separately, the connection banner's "no internet" notice could outlive the
outage by minutes once the line came back.

## Cause

- `keptPage` (`sw.js`) picked the newest cached copy of a path with no check
  that the build files it named were still in the cache. Every update
  changes the content hashes, so a page kept before the last update can
  reference files `trimStatic` already deleted.
- `installOutboundLookup`'s breaker (`outbound-lookup.ts`) used the
  `Breaker`'s default exponential backoff (15 s doubling to a 2-minute
  ceiling) for its own outside-reachability probe, so the longer the line
  had been down the longer it waited before the next probe noticed it was
  back.
- `host-internet.ts` only re-asked the server every fifteen seconds while
  offline, adding its own delay on top of the probe's.

## Fix

- `whole(cache, page)` (`sw.js`) reads a kept page's HTML for the
  `<link rel="stylesheet" href="...">` and `<script src="...">` tags it
  loads (`BUILD_FILE`; preload/prefetch hints and `nomodule` scripts are
  excluded, since the browser may never have fetched those) and confirms
  every one is still in the cache before the page is used. `keptPage` now
  passes over any kept page that fails this check and keeps walking up to
  the nearest whole one, then the offline page - never draws a page missing
  its own build files.
- `outbound-lookup.ts`'s breaker is given a fixed `firstRetryMs`/`maxRetryMs`
  of `PROBE_EVERY_MS / 3` (5 s) instead of the default exponential window, so
  the probe runs at the same pace regardless of how long the line has been
  down.
- `OFFLINE_EVERY_MS` (`host-internet.ts`) dropped from 15 s to 5 s, so the
  notice clears within seconds of the line coming back instead of minutes.

## Regression tests

`dashboard/apps/web/test/app/installable.test.ts`: a kept page whose build
files were trimmed is passed over for the nearest whole page above it, or
the offline page when none is whole.
`dashboard/apps/web/test/lib/host-internet.test.ts`: the offline poll
interval is five seconds, not fifteen.
