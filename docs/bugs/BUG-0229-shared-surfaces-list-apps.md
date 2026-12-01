# BUG-0229: Shared screens listed the apps they knew, so any other app went missing

- Area: Apps, notifications, search, Polar, rich text
- Status: Partly fixed (notification kinds and Overview cards remain, see below)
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
