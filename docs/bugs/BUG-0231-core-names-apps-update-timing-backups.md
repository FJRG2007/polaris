# BUG-0231: Core names installable apps in update timing and backups, so another app goes missing

- Area: Apps, updates, backups
- Status: Fixed in part (what remains is listed below)
- Reported: 2026-12-01 (app-boundary audit of origin/main 68989509d3)

## Seen

Core read installable apps by name on surfaces every app should reach the same
way. An app outside the fixed list silently goes missing: the same class as
Hospitality missing from Account > Assistants on an updated instance.

- `dashboard/apps/web/src/lib/update-busy.ts:26-27` held a scheduled update back
  only for `prisma.hospitalityOrderLine` / `prisma.hospitalityPayment`: a second
  point-of-sale app in service would be restarted mid-order.
- `dashboard/apps/web/src/lib/update-changelog.ts:317-327` worked out the quiet
  hour an update waits for from the same two Hospitality tables only.
- `dashboard/apps/web/src/lib/backups/kinds.ts:17,73-76` listed `minecraft-world`
  among core's kinds (with its words in core's `backups.json` and a
  `minecraft-world` branch in `schemas.ts` and `resource-detail.tsx`), so a kind
  another app's backup source brings had no label, no restore rule and no way to
  be protected from the console.

## Cause

The extension registry already let an app bring a backup source, and nothing
let an app say it was in service; core filled the gaps by naming the one app it
knew.

## Changed

- Update timing: two extension hooks, `busyNow(now)` and
  `activitySamples(since, limit)` (`lib/app-extensions/types.ts`), asked of every
  installed app through `appsBusyNow` / `appActivitySamples`
  (`lib/app-extensions/registry.ts`). A failed install lookup counts the app in,
  so a database hiccup never lets an update cut service. Hospitality answers with
  the reads core used to make, unchanged: the same ten-minute window, the same
  two tables, the same sample size (`apps/hospitality/src/lib/update-activity.ts`).
- Backups: `RESOURCE_KINDS` holds Polaris's own kinds only. An app's source
  describes its kind (`BackupSource.info`: restore rule, beside-the-source copies,
  discovery, and its words per locale from the app's catalogs); the registry
  (`lib/backups/sources/registry.ts`) answers labels, restore rules and the
  console's type filter from it. The protect target accepts any app kind keyed by
  install (`{ kind, installedAppId }`), so a world is still stored as
  `minecraft-world:<install>`: existing protected worlds, their copies and their
  restores are untouched. Game servers' source carries the words that were in
  core (`lib.worldBackup.*` in its `games.json`, en-US and es-ES).
  The compliance evidence report names a world the same way
  (`lib/compliance/evidence-readings.ts` asks the registry in the reader's
  language).
- Guard: `dashboard/apps/web/test/build/app-ids-automations-hooks.test.ts` fails
  when these surfaces name an installable app outside its allowlist, and when an
  allowlist entry goes stale.

## Not changed here (on the guard's allowlist, each with its reason)

- Legit and staying: the one-time world-policy carry-over
  (`lib/backups/adoption.ts`) and `applyWorldSchedule`, part of the host API the
  Game servers World screen calls (`lib/backups/manage.ts`).
- Automations: `game-server.*` and `calendar.*` events are stored by name in
  saved automations, while manifest `events` must be named `<id>.<event>`; moving
  them needs an alias shim. The home/game-servers/crm node labels, icons and run
  errors in `(app)/automations/*` are drawn even where the app is not installed
  and need a manifest field for node words.
- Shortcuts: the calendar and places shortcuts in `packages/core/src/shortcuts.ts`
  are read synchronously in the browser; an app's shortcuts need a client
  registry first.
- Badges: the `arcade` and `servers` ladders (stored as `ladder:arcade`,
  `ladder:servers`) are counted, worded and drawn in core; they need a manifest
  `badges` field and an extension hook that counts them.
- Arcade in chat and the presence reads of games played together
  (`lib/chat/activity-sessions.ts`, the chat activity actions, `components/arcade`,
  `lib/arcade`, `api/arcade`, `lib/presence-activity/{service,recent}.ts`): they
  share the activity-session tables and join rules, which need a generic host
  activity-session API before the arcade code can move. Too large to do safely
  in this change.

## Tests

- `dashboard/apps/web/test/updates/app-busy.test.ts`: any installed app holds an
  update back, an uninstalled one does not, a failed lookup keeps asking.
- `dashboard/apps/web/test/updates/quiet-hour-install.test.ts` and
  `changelog-read.test.ts` now reach Hospitality through its real extension,
  against the same mocked tables: a venue in service still holds the install back
  until the cap, and its service hours still move the quiet hour.
- `dashboard/apps/web/test/backups/app-kinds.test.ts`: an app's kind is
  described, worded (es-ES from the app's catalogs), filtered and protected under
  its old selector; an app cannot take over a core kind.

## Verified

Unit tests and both type-check programs (dashboard with the game-servers and
places sources, and Hospitality's). Not exercised on a real instance: a
scheduled update stepping back while a venue takes orders, and the backups
console listing and restoring a world.
