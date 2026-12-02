# BUG-0231: Core names installable apps in update timing and backups, so another app goes missing

- Area: Apps, updates, backups
- Status: Fixed in part (parts 1 and 2; what remains is listed in each)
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

## Part 2: shortcuts and badges

### Seen

- `dashboard/packages/core/src/shortcuts.ts` held the Calendar app's 33
  shortcuts and Places' 4 clip shortcuts in core's table, with `calendar` and
  `places` in `SHORTCUT_APPS` and their words in core's `shortcuts.json`. An app
  outside that table could not bring a key at all.
- `dashboard/packages/core/src/badges.ts:76-77` listed the `arcade` and
  `servers` ladders; `dashboard/apps/web/src/lib/badges/badge-service.ts:43-66`
  counted them from `prisma.arcadeSessionPlayer` and the game-server player
  tables, and `components/badges/{badges-dialog,badge-icon}.tsx` worded, ordered
  and drew them by name. A third app with a progress badge had nowhere to put it.

### Changed

- `polaris.integrations` (`lib/apps/app-integrations.ts`) gains two fields,
  carried by the bundle manifest for an app built into the image and one
  delivered later alike, and registered on the server and in the browser by the
  same `registerAppIntegrations` (`RuntimeAppsRegistrar`):
  - `shortcuts`: the app's list, its groups and actions with their keys and
    words in every language. `core.registerAppShortcuts` adds them to the table
    (`allShortcuts()`, `shortcutLists()`, `shortcutDefinition()`); a list named
    like one of core's, an id outside the list, or a key everywhere (`global`) is
    refused. The keyboard in `@polaris/ui` recomputes the keys in force when the
    table changes. Calendar and Places declare theirs with the ids they had, so a
    key somebody moved is found where it was.
  - `badges`: a ladder per entry (id, unit, thresholds, words, one SVG glyph).
    `core.registerAppBadgeLadders` adds them (`badgeLadders()`,
    `badgeLadder()`); one named like a core ladder is refused. The app counts it
    through a new extension hook, `badgeValues(userId)`. Games and Game servers
    declare `arcade` and `servers` and count them with the reads core made
    (`apps/arcade/src/lib/badge-values.ts`, `apps/game-servers/src/lib/badge-values.ts`).
- Stored data keeps working:
  - Moved keys: `cleanShortcutOverrides` and the save schema keep a well-formed
    id under a list that is not core's while its app is not registered (not
    installed, or its bundle not loaded yet), so a save never drops it.
  - Earned levels: `BadgeUnlock` rows keep their `ladder:arcade` /
    `ladder:servers` keys. A ladder whose app's count failed is neither written
    nor taken back (missing is "not known now", never zero); one whose app is not
    installed is not shown, and its rows and its place in the person's
    arrangement are kept for when it is again.
- Guard: the shortcut and badge files leave the allowlist. `shortcuts.ts` stays
  on it as a legit exception: `tasks.calendar.*` is Tasks' own calendar view,
  which the pattern reads as the Calendar app's id.

### Not changed in part 2 (still on the guard's allowlist)

- Automations, all of it: the stored `game-server.*` / `calendar.event-starting`
  events, the app node labels, icons and run errors, the catalog groups, the
  templates and `APP_EVENT_APPS`. The events are also emitted from core
  (`lib/automations/game-server-events.ts`, called by the install power switch
  and through the host API), so moving them means moving the emitters, an alias
  shim over three stored places (the trigger rows' `subjectKey`, the graph's
  `core.onEvent` config and the waits resumed by name) and a nullable field kind
  for manifest events (`cause` is null when a crash has no cause). Done halfway it
  would leave saved automations triggering on one name and drawn under another;
  it is its own change.
- Arcade in chat and the presence reads of games played together, as in part 1.

### Tests

- `dashboard/packages/core/test/shortcuts/app-shortcuts.test.ts`: an app's list
  joins after core's, cannot take a core list, id or `global`; moved keys of an
  app that is not registered survive clean and save, and apply once it is.
- `dashboard/apps/web/test/apps/app-shortcuts-badges.test.ts`: every app
  package's shortcuts and badges parse whole with en-US and es-ES words; Calendar
  and Places keys and the Games / Game servers ladders register under their
  stored ids; an app ladder cannot replace a core one.
- `dashboard/apps/web/test/badges/badge-service.test.ts`: an app ladder is
  counted, worded and recorded; levels earned before the move survive a failed
  count and an uninstalled app, with the arrangement row, and show again.

### Verified

Unit tests and the type-check programs. Not exercised on a real instance: the
shortcut settings and Calendar's `?` sheet listing the app keys, and a profile
showing the Player and Explorer badges.
