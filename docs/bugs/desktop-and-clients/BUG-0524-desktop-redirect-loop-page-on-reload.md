# BUG-0524: "This page kept redirecting" for a page that redirected nowhere

- Area: Dashboard, seen in the desktop app
- Status: Fixed, watching
- Reported: 2026-12-31 (owner)
- Where: `dashboard/apps/web/src/lib/redirect-loop.ts`, `dashboard/apps/web/src/lib/stale-build.ts`

## Seen

After the raw page of BUG-0523, the desktop window showed the loop page. The
instance logged `cut a redirect loop at /router/networks/<id>/guests`, a screen
with no redirect of its own.

## Cause

The loop breaker counts every page load and forgets them only when
`RedirectTrail`, a React component, has been mounted for 1.5 s. On a page whose
scripts did not arrive it never mounts, so plain reloads of one address counted
as redirects. The missing-file recovery reloads up to three times, and the third
visit is what the breaker calls a loop: one guard set off the other. Reproduced
in headless Chromium with a script answering 404: two loads, then the 508 page.

A browser at that moment had all its files, so only the desktop window saw it.

## Fix

- The layout also forgets the trail from an inline script once the document has
  loaded, which needs no file of the build.
- Every reload made by the recovery, and the desktop app's own, forgets the
  trail first.
- The desktop app leaves the loop page by itself once, with the trail cleared.

## Guard

`dashboard/apps/web/test/auth/redirect-loop.test.ts`,
`clients/desktop/test/main/page-render.test.ts`.

## Lesson

A guard that is switched off by application code is on for exactly the pages
where that code failed to run.
