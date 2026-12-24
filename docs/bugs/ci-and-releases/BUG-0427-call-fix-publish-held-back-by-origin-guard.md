# BUG-0427: The call fix's publish was held back by the shared-link origin guard

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-19, found while watching main's publish

## What happened

The publish of c94a6fe (BUG-0426, a call survives an update) failed its web
tests, so the image was held back and the fix did not reach the Update button.
One test failed out of 3224: `test/domains/shared-link-origin-guard.test.ts`,
"only read the page's origin where nothing leaves this tab".

## Why

`lib/hard-navigation-guard.ts` compares a request's origin with
`location.origin` to recognize the router's own same-page requests. The guard
test counts every read of the page's origin outside its allow list, and the
new file was not on it. The fix was pushed after only its own test ran
locally, not the repository-wide guards.

## Fix

- `dashboard/apps/web/test/domains/shared-link-origin-guard.test.ts`: the
  guard's single same-page read is allowed, with its reason. Nothing it reads
  leaves the tab, so no shared link is built on it.
