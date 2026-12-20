# BUG-0383: A Polaris server update showed "This screen stopped working" until reloaded by hand

- Area: Dashboard
- Status: Fixed, watching (not reproduced)
- Reported: 2026-12-12
- Where: `dashboard/apps/web/src/lib/server-restart.ts`,
  `dashboard/apps/web/src/lib/use-restart-recovery.ts`,
  `dashboard/apps/web/src/components/restart-notice.tsx`,
  `dashboard/apps/web/src/app/(app)/error.tsx`,
  `dashboard/apps/web/src/app/oauth/error.tsx`,
  `dashboard/apps/web/src/app/global-error.tsx`,
  `clients/desktop/src/main/reachability.ts`,
  `clients/desktop/src/main/index.ts`

## What happened

While the Polaris server updated, the desktop app showed the sign-in area's
error screen: "This screen stopped working - An error occurred in the Server
Components render ... Reference: <digest>", with a Reload button. Reloading by
hand fixed it.

## Cause

A request in flight while the dashboard rolled over landed on the container
on its way out (or on nothing), so the page's Server Components render failed
with only a digest. The boundaries already recover from a build that changed
(`useStaleRecovery`: "Server Action not found", missing chunks) and from a
request that never left the computer (`useNetworkRetry`), but a server-side
render failure matched neither and was shown as a fault in the page. The
desktop shell reconnects by itself when a load fails or the dashboard's
offline page answers, but a gateway error page from the edge (502/503/504)
finished loading and was taken for Polaris.

## Fix

- `server-restart.ts` (pure): a failure is watched as a possible restart when
  it came back from the server's side (a digest, the Server Components render
  message, a gateway status, a refused or reset connection), or when the
  request never reached the server while an update is known to be under way
  (`updateInProgress`). `decideRestart` says what each look at `/api/version`
  means: no answer -> keep waiting; a new build, or an answer after having
  been down, or an update under way -> reload; an immediate answer on the
  same build with no update -> the real error; still no answer after 5
  minutes -> the real error.
- `use-restart-recovery.ts`: the three boundaries (app, sign-in, global) look
  at the server with backoff (1, 2, 4, 8, then every 15 s) and show "Polaris
  is updating" (or "Reconnecting to Polaris" when no update is known) with
  "This page reloads by itself as soon as Polaris answers again." The reload
  goes through `reloadNow`, so drafts are written down first, and through the
  same per-tab reload budget as a stale build, so it cannot loop. An error
  shown this way is not reported as a client fault.
- Desktop: `finishedLoad` reads a main-frame 502/503/504 as Polaris not
  answering, which takes the existing path - look for the same Polaris
  elsewhere, else the "restarting or not answering yet" sheet and the
  reconnect that loads Polaris back when it answers.

## Regression tests

- `dashboard/apps/web/test/lib/server-restart.test.ts`: which failures are
  watched, every verdict of `decideRestart` (wait, reload, real error, the
  5-minute bound) and the backoff.
- `clients/desktop/test/main/reachability.test.ts`: a gateway status is
  offline, any other status is the page it is.

## Not verified

The rollover itself was not exercised: no Docker on the development machine.
The boundaries' rendering was type-checked, not drawn.
