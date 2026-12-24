# BUG-0243: Stopping a game server froze the list for seconds, and power actions waited for the server

- Area: Game servers
- Status: Fixed, watching
- Reported: 2026-12-02 (owner)

## Seen

1. The Game servers list was often slow to load and to refresh.
2. In Polaris desktop, choosing Stop from a server's context menu left the page
   unresponsive for a few seconds.
3. Start, stop and restart (from the list, the context menu and a server's own
   page) showed nothing until the server had answered: no Starting or Stopping,
   the old state on the badge and every button disabled meanwhile.

## Cause

1. The list page rendered nothing until a server-side render finished that read
   every app the account has with every column (each one's whole configuration)
   to keep only the game servers, ran a second query for copies in progress, and
   asked per server who may manage it (one ownership query per row, even for an
   administrator, who holds everything anyway). After every action the page then
   re-read the live state - a round trip into every container - and re-rendered
   the whole page again.
2. Every row's buttons hung off one page-wide `useTransition` in `games-view.tsx`.
   A stop writes the world out and waits for the container to go down, then the
   action re-rendered the page (`revalidatePath`), then `reload()` asked every
   container and `router.refresh()` rendered it all once more - and the whole
   table, on every row, stayed disabled for all of it. The power action was also
   a server action, which Next runs one at a time: a star, a second Stop or a
   refresh pressed meanwhile queued behind the stop.
3. No screen showed an intent. The list, the context menu and the server header
   (`installed-app-dashboard.tsx`) all waited for the action before changing
   anything; the restart planner and the Sounds tab did the same for a restart.

## Fix

- Power actions go through one module, `apps/game-servers/src/lib/games-power.ts`
  (`runPowerAction`: start, stop, restart, redeploy), used by the list's server
  actions and by a new route, `POST /api/apps/games/power` (Zod-validated body,
  same-origin check, `games.manage` asked per server). The screens call the route
  with `components/power-request.ts`, so a slow stop never queues anything else.
- The list row is optimistic through the shared `useOptimisticValue`
  (`@polaris/ui`): Start/Stop flip and the badge says Starting / Stopping /
  Redeploying the moment they are pressed (`list.ts`: `PowerIntent`, `rowPower`,
  `withPower`, new `stopping` and `redeploying` states). Only that row's power
  control waits; a refusal restores the row and shows a toast naming the server.
  A start that went through keeps saying Starting until the live reading moves,
  instead of flashing Not running.
- After a power action the list re-reads only its own records (one query), not
  every container and not the whole page. Starring or archiving no longer holds
  the table in a transition or re-renders the page.
- The list page reads only game servers, only the columns it draws, in one query
  (copy states parsed off the same rows), and skips the per-server permission
  queries for an administrator not viewing as somebody else.
- The server header's Start/Stop is optimistic the same way (badge Starting /
  Stopping, spinner on the button, rollback with a toast); Redeploy says
  Redeploying and no longer disables the page. Restart now in the restart planner
  and in the Sounds tab shows Restarting at once and rolls back on refusal.

## Not changed

- The server header still uses the generic installed-app server action, which
  asks `deploy.manage`: an account that only holds `games.manage` on a server sees
  the header's Stop and is refused by it. Pre-existing, unrelated to the freeze.

## Verified

- `dashboard/apps/web/test/apps/game-power-optimistic.test.tsx`: Stop shows
  Stopping before anything answers, the other row stays usable, a refusal puts
  the row back with the reason.
- `dashboard/apps/web/test/apps/installed-power-optimistic.test.tsx`: the header.
- `dashboard/apps/web/test/apps/game-power.test.ts`: intents, status mapping,
  the route's schema and how the client reads its answers.
- Not exercised against a real container or in the desktop app (no Docker on the
  development machine).

## If it happens again

- Which screen (list, context menu, server page), and whether the badge changed
  at all when pressed.
- The network panel's timing for `/api/apps/games/power` and `/api/apps/games`.
- Whether other buttons on the page stayed clickable while it waited.
