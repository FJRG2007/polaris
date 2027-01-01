# BUG-0523: The desktop window showed a page with no styles until Polaris was restarted

- Area: Desktop app and dashboard
- Status: Fixed, watching
- Reported: 2026-12-31 (owner, and before)
- Where: `dashboard/apps/web/src/lib/stale-build.ts` (`recoverMissingChunks`), `clients/desktop/src/main/page-render.ts`

## Seen

The desktop window held only a giant blue Polaris star on a dark page with a
scrollbar: the page's HTML without its stylesheet. The same instance worked in a
browser; only quitting the desktop app fixed it.

## Cause

`recoverMissingChunks` listened for a failing stylesheet from an inline script
in the head. React places the build's stylesheets *before* that script, and a
script waits for the stylesheets above it, so one that answered 404 had already
failed before anything listened. Nothing else looks at stylesheets: error
boundaries never hear of them. Reproduced in headless Chromium: the error event
is missed and the link is left with an empty sheet (no rules, not `null`).

The desktop app had no check of its own, and no reload anybody reaches for.

Which request failed on the reported machine is not known: there is no log of
it. A file asked of the other container while an update rolls over is the case
the recovery script was written for.

## Fix

- The script also looks at what arrived once the page has loaded, asks again for
  a stylesheet with no rules, and on a missing one covers the page and reloads
  it, then once a minute, never over unsaved work.
- The desktop app runs the same check from outside after every load, so it
  recovers against an instance that is not updated yet.
- The offline worker no longer keeps a page answered in a build file's place.

## Guard

`dashboard/apps/web/test/components/stale-build.test.ts`,
`clients/desktop/test/main/page-render.test.ts`,
`dashboard/apps/web/test/app/installable.test.ts`.

## Lesson

A load-failure listener only hears what fails after it is installed. Check the
state as well as listening for the event.
