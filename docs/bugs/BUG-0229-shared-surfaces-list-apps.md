# BUG-0229: Shared screens listed the apps they knew, so any other app went missing

- Area: Apps, notifications, search, Polar, rich text
- Status: Partly fixed (Overview cards remain, see Part 2)
- Reported: 2026-12-01 (app-boundary audit at origin/main 68989509d3)

## Seen

Several core surfaces worked only for the apps written into them. An installed
app outside those lists silently got less: a notice linking to a delivered app
(`/x/<id>/...`) said a bare "Open page", Polar's screen context had no kind for
its screens, search's `/records` was offered only to people who could open the
CRM whatever app answered record search, and the launcher's clock commands
existed only because the palette checked for Calendar by name.

## Cause

Core held app-specific tables instead of reading what each app declares:

- `apps/web/src/lib/notifications/notice-target.ts`: regexes and labels for
  `/calendar`, `/cal/vote`, `/places`, `/places/devices`, `/hospitality`.
- `apps/web/src/lib/polar/screen.ts`: route -> kind rows for calendar, places,
  crm, arcade, status-pages, hospitality, translate, cloud-servers,
  security-scans.
- `apps/web/src/components/rich-text/references.ts`: `/calendar/e/<id>` as the
  page of an `event` reference, both ways.
- `apps/web/src/lib/search/scopes.ts`: the `records` scope gated on
  `apps: ["crm"]`, plus the `crm` keyword.
- `apps/web/src/components/command-palette.tsx`: the clock row gated on
  `"calendar"`, posting to `/api/calendar/time/quick` and opening
  `/calendar/time`.
- `apps/web/messages/*/components.json`:
  `notice.open.event|calendar|places|devices|hospitality`.

## Changed

- New manifest block `polaris.integrations`
  (`apps/web/src/lib/apps/app-integrations.ts`): `opens` (a notice's
  "Open ..." words per route), `screenKinds`, `references`, `recordWords` and
  `launcherParsers` (a core parser, `clock`, answered by one of the app's API
  routes). Every route must be under a path the app's bundle serves or
  `/x/<id>`; anything else is dropped, so an app cannot relabel or claim a core
  screen or another app's. Core's own rules are still tried first.
- The bundler copies the block into the bundle manifest
  (`packages/app-host/bundler/build.mjs`), so an app built into the image and
  one delivered later declare it the same way, offline included. The server
  registers the loaded bundles' views whenever one is loaded, swapped or
  unloaded (`lib/app-bundles/integrations.ts`, `loader.ts`), and the layout
  hands the browser the same views in the reader's language
  (`RuntimeAppsRegistrar`).
- `records` is offered when an app the reader can open answers record search:
  its extension has `searchRecords` and, for a catalog-delivered app,
  `provides.searchRecords` allows it.
- Calendar, Places, Hospitality, CRM, Arcade, Status pages, Translate, Cloud
  servers and Security scans declare their entries in their own package.json.
  Labels moved there in en-US and es-ES with the same words; `/x/hospitality`
  now says "Open register" instead of "Open page".
- Stored data is unchanged: references stay `polaris:event/<id>`, and notice
  labels are worked out from the link, so every notice already on the bell
  gets the app's words.

## Not done here

- Calendar, Places and Hospitality notification kinds and groups
  (`packages/core/src/schemas/notifications.ts`): stored group mutes, the
  group's mark and access gate, and the translations are keyed by the group id;
  moving them needs a carry-over of those rows.
- Calendar and game-server Overview cards (`lib/overview/*`,
  `packages/core/src/schemas/overview.ts`, `home/overview-grid.tsx`): saved
  layouts store the card kinds.
- Routes served by core pages (`/game-servers`, UPS under `/places/ups`) keep
  their core rows.

Each is listed with its reason in the guard's allowlist.

## Tests

- `dashboard/apps/web/test/apps/app-integrations.test.ts`: every package's
  block parses with nothing dropped; with no app installed none of the surfaces
  carries an app; with them installed each surface gives the same words and
  kinds as before, in both languages; route ownership.
- `dashboard/apps/web/test/apps/app-boundary-surfaces.test.ts`: guard over the
  surfaces, with app ids and served paths read from the packages and an
  allowlist whose every entry must still match.
- Updated: `test/polar/screen-context.test.ts` (every app package's routes),
  `test/search/commands.test.ts`.

## Verified

Targeted vitest and the web typecheck locally; CI runs the rest. The image's
bundle build and a real instance with these apps installed were not exercised
here.

## Part 2: notification kinds and groups

### Cause

`packages/core/src/schemas/notifications.ts` listed Calendar's eight kinds
(`calendar.*`), Places' nine (`places.*`) and Hospitality's
`hospitality.offlineStep` in `NOTIFICATION_EVENTS`, with the groups
`calendar` and `hospitality` in `NOTIFICATION_GROUPS` and
`NOTIFICATION_GROUP_LABEL`; the stored hold schema
(`notification-holds.ts`) accepted only `z.enum(NOTIFICATION_GROUPS)`, and the
labels lived in `messages/*/accountNotifications.json` under
`events.calendar*`, `events.places*`, `events.hospitality*` and
`groups.calendar|hospitality`. An installed app outside the list could only
file its kinds under the generic "Apps" group with its name in front.

Two latent data-loss paths came with any move: `parseNotificationPreferences`
dropped an account's whole rule set when one key named an event nobody
declared, and `parseNotificationHolds` dropped each hold on an unknown event or
group - so a server where an app's bundle had not loaded yet (boot, a failed
fetch retrying) would have erased those rows on the next save.

### Changed

- `polaris.integrations` gains `notificationGroups` (`id`, localized `label`,
  `after`) and `notificationKinds` (`id`, optional `group`, localized `label` and
  `description`, `level`, `target`, `defaults`, `unreadWhenViewing`). Calendar,
  Places and Hospitality declare theirs in their package.json, with the ids,
  groups, levels, pages, defaults and en-US/es-ES words they had. Places'
  litter-box kinds gained Spanish words (they had none).
- `registerAppIntegrations` registers them in core through
  `registerAppNotificationKinds(app, name, kinds, { source: "integrations", own })`:
  `own` keeps each kind's group and unprefixed label, and `source` gives the
  registration its own retain key, so the catalog's
  `retainAppNotificationKinds` (source `catalog`) never wipes them. A kind's id
  and group must be the app id or a top segment of a route its bundle serves
  (Places is `home` and serves `/places`); `security`, `alerts`, `apps` and
  `system` cannot be claimed as an app's own; the page must be the app's.
- Core: `NotificationGroup` is core's groups or a registered one;
  `notificationGroups()` lists them with each app group after the one it names
  (Calendar after Tasks, Hospitality after Places, as before);
  `isNotificationGroup`, `notificationGroupApp`, `notificationGroupLabel`,
  `notificationEventWords`. `places` stays a core group: core's UPS and NAS
  alerts are in it.
- `group-apps.ts` (mark and access gate), `event-names.ts` (labels in the
  reader's language, same on server and browser), `event-groups.tsx` and
  `app-mutes.ts` (an app's right-click mute covers the groups it registered)
  read the registered groups.
- Carry-over: stored rules and holds keep any well-formed id nobody declares
  right now; it applies to nothing until the app registers it, and new ones are
  still validated against the live catalog. Stored ids are unchanged
  (`group:calendar`, `event:hospitality.offlineStep`, `calendar.invitation`),
  so no row is rewritten.

### Tests

- `dashboard/apps/web/test/notifications/app-kinds-carryover.test.ts`: a bar
  manager's stored holds and rules (realistic rows) parse identically before
  and after the apps register, keep muting and scheduling, and keep their rules;
  every moved kind keeps its id, group, level, page and defaults and its en-US
  and es-ES names; the group order and names; marks and gates; the catalog's
  retain does not wipe them; an app cannot claim another namespace, a reserved
  group or another app's page.
- `packages/core/test/notification-holds.test.ts`,
  `packages/core/test/notifications.test.ts`: a broken entry drops alone, an
  undeclared but well-formed one is kept without applying.
- The guard drops the notification entries from its allowlist and covers
  `notification-holds.ts`, `group-apps.ts`, `app-mutes.ts` and
  `event-names.ts` too; only UPS's `/places` page remains, with its reason.

### Still not done

The Calendar and game-server Overview cards stay core's (guard allowlist,
`OVERVIEW`). Moving them needs two things the app widget protocol does not
have yet: a card an app puts on every Overview by default at a catalog
position (built-in cards are on by default; app cards only once added), and a
card drawn in the browser (Coming up formats times in the reader's zone, and
the game-server card polls live). Rendering them as generic `AppWidgetView`
items would change what saved layouts show.

### Not exercised

No real instance: bundle build into the image, the browser registration on
Account > Notifications and the webhook picker, and an install whose Calendar
bundle loads late were covered by tests only.
