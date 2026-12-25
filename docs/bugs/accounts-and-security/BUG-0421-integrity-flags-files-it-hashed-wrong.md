---
id: BUG-0421
title: Polaris desktop says the page's code was changed after a restart, though the files on disk match
status: fixed-watching
area: integrity
location: dashboard/packages/core/src/integrity.ts
related:
  - dashboard/packages/core/src/integrity-guard.ts
  - dashboard/packages/core/src/integrity-paths.ts
  - clients/desktop/src/main/integrity.ts
  - docs/bugs/accounts-and-security/BUG-0024-integrity-flags-dynamic-route-chunks.md
  - docs/bugs/accounts-and-security/BUG-0039-integrity-flags-previous-build-after-update.md
reported: 2026-12-18
fixed: 2026-12-18
---

## What was seen

The red "This page's code was changed" warning listed several
`/_next/static/chunks/*.js` files. On the server every one of them hashed
exactly to the published manifests of both builds involved. At the same time
the window showed only the star with no styles: the dashboard was restarting
for an update. Third false alarm after BUG-0024 and BUG-0039.

## Cause

The page (and the desktop main process for files the page could not hash)
re-fetched each file with `cache: "force-cache"` and hashed whatever answered
with `response.ok`. During a restart that is not the file: the edge or a
fallback page answers 200 with HTML, a body can be cut short, or the HTTP cache
hands back an entry stored from such an answer. The digest of those bytes
differs from the manifest, and any difference was "changed".

## Fix

- A digest only counts when the response is really that file: status 200, a
  content type of the extension (javascript, css, wasm), never HTML, and a body
  as long as it declared. Anything else hashes to "" and is not checked
  (`responseDigest` in `integrity-paths.ts`, used by the page, the desktop and
  the extension).
- Before a "changed" verdict leaves the shared checker, each differing file is
  fetched again with `cache: "no-store"`, six at a time. When every fresh copy
  matches the page's own bytes, the verdict stands. When one contradicts them,
  the page is judged again on the fresh digests, and a page that would now pass
  is `unverifiable` / `stale-cache`: no warning, but never "verified" either,
  since the bytes the page ran are not the ones checked. A fresh fetch that fails, answers 5xx or is not the file gives
  `unverifiable` / `fetch-failed` (the page asks again with its next files),
  never "changed". A fresh, valid file that still differs stays "changed".

Tests: `dashboard/packages/core/test/integrity-checker.test.ts`,
`integrity-guard.test.ts`, `clients/desktop/test/main/integrity.test.ts`.

## Rollout

The page half ships with the dashboard and the extension (0.1.404). The desktop
app bundles the shared checker in its main process, so it needs a desktop
release to get the fix.
