# BUG-0333: Choosing a section of a telemetry project redrew the whole screen

- Area: Telemetry, installed apps, game servers, plugins
- Status: Fixed
- Reported: 2026-12-07, by the owner
- Where: `dashboard/apps/web/src/app/(app)/telemetry/[project]/layout.tsx`,
  `dashboard/apps/web/src/app/(app)/apps/installed/[id]/layout.tsx`,
  `dashboard/apps/web/src/app/(app)/game-servers/[id]/layout.tsx`

## What happened

In Telemetry > Projects > a project, every click on Issues, Events, Performance,
Releases, Environments, Alerts, Client, Reporters or Settings deformed the
screen: the project name turned into a skeleton, the section rail lost its
counts and its Releases and Environments entries and then got them back, and
the section under it appeared from a skeleton in a different place. Parts that
had nothing to do with the click changed with it.

## Cause

Each section is an address under one optional catch-all,
`telemetry/[project]/[[...rest]]`, and the page of that catch-all drew the
whole project view - heading, rail and section - as one client component that
read the project's overview on mount. Next draws every segment as its own React
tree, keyed by the segment (`createRouterCacheKey` in `layout-router`), and
`[[...rest]]` is a different segment for every section. So each click unmounted
the whole view and mounted a new one with no data: the heading and rail went
back to their loading state while the overview was read again, the rail drew
without Releases and Environments until it arrived, and the section's own list
started from a skeleton even when it had been open a moment earlier.

There was no loading boundary under the shared layout either, so Next's
prefetch of the next section carried no tree (`walk-tree-with-flight-router-state`
returns only the router state when there is no `loading` in the subtree) and
the click also waited on the server before anything moved.

Installed apps and game servers (`[id]/[[...tab]]`) had the same shape: the
page drew the heading, the status, the controls and the app's panel, and each
tab re-ran every access check and remounted all of it - a Minecraft console
dropped and reconnected on every tab.

## Fix

- The frame moved into a layout above the catch-all (`ProjectShell`,
  `InstalledAppScreen` as the frame). It stays mounted between sections and
  reads the open section from the address (`projectRouteOf`; the game panels
  already read theirs with `usePathname`). The catch-all's page draws nothing:
  telemetry's asks the same access question as the layout, and an installed
  app's checks that the tab exists and may be opened (`InstalledAppTab`).
- A `loading.tsx` that draws nothing sits beside each catch-all, so the
  prefetch reaches the route and a click changes the address, and the section,
  at once.
- The telemetry overview is kept per project (memory for this tab, session
  storage for a reload) and the issue, event, activity and alert-history lists
  keep their first page (`useCursorList`'s `cache`), so a section visited before
  draws immediately and is read again behind it.
- A plugin's screen other than General (Actions, Profiles...) sketched the
  plugin's 72px heading while loading, where only a one-line title lands; it
  now sketches the title.

Covered in `test/navigation/tab-frames-in-layouts.test.ts` (the frame lives in
the layout, the page and the loading boundary draw nothing, the address is read
correctly) and `test/telemetry/cursor-list-cache.test.tsx`.

## Not changed

App bundles mounted under a catch-all (`places/[[...path]]`, `crm`,
`finance`, `hospitality`, `calendar`, `x/[appId]`...) draw each of their
screens as a page of the bundle, and the bundle contract has no layouts, so a
frame an app draws inside its page is remounted on every navigation within it.
Fixing that means adding layouts to the bundle manifest and to every app that
draws a shared frame; it is a change to the app contract, not to these routes.
