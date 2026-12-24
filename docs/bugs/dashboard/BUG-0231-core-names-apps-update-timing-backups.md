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

## Part 3: automations, the developer API, and live refresh

### Seen

The owner, 2026-12-02: just as an app's manifest brings its permissions,
widgets and MCP tools, it must bring its automations and its part of the
developer API, and an install, update or uninstall must reach Polar and every
list derived from a manifest without a restart.

### Changed

- **Events from the manifest, under the names already stored.** Game servers
  (`game-server.started`, `.stopped`, `.crashed`, `.player-joined`) and Calendar
  (`calendar.event-starting`) declare their events in `polaris.catalog.events`;
  core's `APP_EVENTS` / `APP_EVENT_APPS` list only Polaris's own sources now. No
  alias shim was needed: a manifest may claim a namespace besides its id
  (`eventNamespaces: ["game-server"]`), so the trigger rows' `subjectKey`, the
  graph's `core.onEvent` config and the waits resumed by name keep matching with
  no migration. A namespace can never be a built-in prefix or one another app
  holds.
- Event fields gained `nullable` (the crash `cause`) and `formats`
  (`startsAt: datetime`), kept apart from `fields` so an older host still reads
  the entry; on such a host the built-in definitions still win.
- An event may be gated by a permission the manifest asks for (`games.read`),
  not only one under the app's id. Who receives one is unchanged: Game servers
  still checks `deploy.read` on the install (`emitInstallEvent`, new and generic).
- **Names stay reserved after the app goes** (`isAppOwnedEventName`): an Announce
  step cannot send `game-server.*` while Game servers is away, and no other app
  can claim the prefix, so its stored automations are neither deleted nor woken
  by somebody else. They show the event's words while the manifest is listed and
  resume on reinstall.
- **Emitters**: the install power switch no longer calls a game-server function;
  it calls `AppExtension.afterPowerSwitched`, which Game servers implements.
  `lib/automations/game-server-events.ts` stays only as the host API 1.0
  functions old bundles call, built on `emitInstallEvent`.
- **Templates from the manifest**: `polaris.catalog.automationTemplates` (event,
  notify or chat message step, placeholders, words in every locale). "Post in
  chat when a game server crashes", "Notify me when a player joins" and "Notify
  me before an event starts" moved out of core with their words; offered only
  where the app is installed and its event is offered to the reader.
- Picker presets for the moved events left `node-catalog.ts`; a manifest event's
  group and an app template wear the app's own icon (`findApp(id).icon`), and the
  event's words come from the browser's copy of the manifest, in the reader's
  language.
- **Developer API**: `AppExtension.apiRoutes` lists an app's REST routes (host
  API 1.5) in the OpenAPI document (`/api/openapi.json`), only while the app is
  installed, only under `/api/<id>/` and behind one of its own scopes.
  Hospitality declares its 13 routes. Core's `/api/v1`, `lib/api-docs`, the MCP
  tools and the API keys screens name no installable app, and are now guarded.
- **Live refresh**: `lib/apps/app-set-changes.ts` is one signal, fired by every
  install, uninstall and duplicate (`invalidateInstallPresence`) and by a changed
  manifest (`registerRuntimeApps`). Open MCP SSE streams are told
  `notifications/tools|resources|prompts/list_changed`, and `initialize` now
  says `listChanged: true`. Polar and the MCP `tools/list` already rebuild the
  tool list per call from the registry and install presence, and every call is
  checked against the caller's current permissions, so they follow at once.

### Caches of manifest-derived data

| Cache | Refreshed on install / update / uninstall |
| --- | --- |
| Server registries (events, steps, templates, MCP tools, permissions, kinds) | `registerRuntimeApps` replaces them on a changed catalog |
| Browser registries | the layout re-registers on every render (`RuntimeAppsRegistrar`) |
| Install presence (15 s) | `invalidateInstallPresence` on every path, which now fires `appSetChanged` |
| Polar's tool list | rebuilt per turn (`polarTools` -> `mcpTools`) |
| MCP clients' cached `tools/list` | `list_changed` on open SSE streams; Streamable HTTP clients list again per session |
| OpenAPI document | built per request; `max-age=300` for HTTP caches |
| Automation template gallery | `useCachedAction`, revalidated in the background |

### Not changed in part 3 (still on the guard's allowlist)

- Places, CRM and Game servers **extension nodes** (`home.*`, `crm.*`,
  `game-servers.action.*`): their labels, icons, run errors, picker groups and
  the list's origin chips stay in `shared.tsx`, `node-catalog.ts`,
  `canvas-editor.tsx`, `run-detail.tsx` and `automations-list.tsx`. They are code
  nodes from `AppExtension.automationNodes`, not manifest steps; moving their
  words needs a manifest declaration of a node's type, kind, icon and run
  errors, with the settings panels the editor draws - its own change.
- `lib/mcp/scope-table.ts` files the `calendar.*`, `crm.use`, `home.*`,
  `arcade.*` and `places.*` scopes: core `PERMISSIONS` keys that roles and stored
  API keys hold, older than manifest permissions (BUG-0227). Existing keys keep
  them whether the app is installed or not.
- The API reference page (`/account/api-keys/reference`) does not list app
  routes yet; the OpenAPI document does.

### Tests

- `dashboard/apps/web/test/apps/app-automations-manifest.test.ts`: the real Game
  servers and Calendar manifests register under the stored names with en-US and
  es-ES words; payloads keep the core shapes (null cause, ISO start time); a
  template builds a trigger on the stored name; a gone app's names stay reserved
  and come back on reinstall; a v1 -> v2 -> uninstall manifest swaps events and
  MCP tools and fires the change signal; the `list_changed` messages.
- `dashboard/apps/web/test/build/app-ids-automations-hooks.test.ts`: the core
  automation files left the allowlist; the developer API surfaces joined the
  guard.

### Verified

Unit tests and the type-check programs. Not exercised on a real instance: a
saved Game servers automation firing after the update, the template gallery,
and an MCP client listing again on `list_changed`.

## Part 4: extension nodes and the API reference

### Seen

Part 3 left two things naming apps in core: the words, icons, run errors,
picker groups and origin chips of the Places, CRM and Game servers extension
nodes, and an API reference page that listed only Polaris's own routes. The
owner's decision: core names no optional app, and every app's automation
pieces and developer API docs come from its manifest.

### Changed

- **Extension nodes from the manifest.** `polaris.catalog.automationNodes`
  declares each node an app's extension runs: its type (`<id>.<kind>.<name>`),
  kind (`trigger`, `condition`, `action`), a lucide icon name from the
  manifest icon vocabulary (`APP_ICONS`), its label and optional hint in every
  locale, and `notice` for a node whose output is a notice report (Places'
  "tell somebody"). `automationRunErrors` words the run error codes those nodes
  store; `automationOriginRefs` words what an automation the app made acts on
  (the CRM's companies, people and opportunities). Places, CRM and Game
  servers declare theirs in en-US and es-ES, with the words that used to live in
  `automations.json`.
- All three fields are additive and default to empty, so an older host still
  reads the entry (and ignores them), and a manifest without them still reads
  here.
- They reach the dashboard like templates: `runtime-catalog-schema.ts` reads
  them, `runtimeViews` words them in the reader's language,
  `registerRuntimeApps` keeps them with a `retainAppNodes` / `registerAppNodes`
  pair in the new `packages/core/src/automation-app-nodes.ts`, and
  `scripts/app-catalog.mjs` carries them into the published catalog and the
  image's bundle index.
- **The screens read that registry.** `nodeTitle`, `nodeHint` and `NodeIcon`
  (`shared.tsx`), `useRunError`, the picker (`node-catalog.ts` lists an
  installed app's nodes from it, triggers and steps under the app's id), the
  picker group's name and icon (the app's own, from its manifest),
  `run-detail.tsx`'s notice report, and the list's origin chips and "CRM:
  People" prefix (`automations-list.tsx`, any app that made a row, by its
  manifest's name). `APP_NODE_KEYS`, the app entries of `NODE_ICONS` and
  `RUN_ERRORS`, `PLACES_*`, `CRM_*`, `APP_STEPS["game-servers"]`,
  `GROUP_ICONS.places/crm`, `ORIGIN_APPS` and `CRM_OBJECTS` are gone, with their
  keys in `automations.json`.
- **Nothing stored changes.** The node types are the ones saved graphs and past
  runs hold. Words are registered for every app the catalog lists, installed or
  not, so a saved graph still names an absent app's node, and the editor shows
  it as unavailable with an install link (`appNodes.missing`), never dropped;
  only the picker is filtered by the installed apps.
- **API reference.** `/account/api-keys/reference` adds the installed apps'
  routes from `appApiRoutes()`, the same source as `/api/openapi.json`: each
  under the app's name in the reader's language, worded by the route's summary,
  with "Needs the `<scope>` scope." and the common error statuses in every
  locale (`apiKeys.reference.needsScope`, `apiKeys.reference.commonErrors`).
  An uninstalled app's routes are not listed; one over a path Polaris documents
  itself is left out, as in the OpenAPI document. Both share
  `appOperationId` and `COMMON_ERRORS` (`lib/api-docs/openapi.ts`).

### Not changed in part 4

- A node's settings panel is still drawn by the app's own client code (the
  extension slot `node-fields.tsx` hands it), not from declared fields: those
  are the app's code, loaded only while it is installed, and name no app in core.
- The app routes' summaries are the English the extension declares; a route
  has no per-locale summary in `AppApiRoute` yet.
- `lib/mcp/scope-table.ts`, as part 3 says.

### Tests

- `dashboard/apps/web/test/apps/app-automation-nodes.test.ts`: the real Places,
  CRM and Game servers manifests declare every stored type, with a known icon
  and words in en-US and es-ES, and exactly the nodes each extension runs; run
  errors and origin refs read in both locales, `useRunError` included; the
  picker offers an app's nodes only while it is installed, its words stay while
  the manifest is listed; a node outside the app's id or of the wrong kind is
  refused; a manifest without the new fields still reads.
- `dashboard/apps/web/test/api-docs/app-reference.test.ts`: app routes appear
  only while the app is installed, match the OpenAPI document's operation ids
  and summaries, carry the scope and the statuses in en-US and es-ES, and never
  shadow a documented route.
- The picker tests (`node-catalog`, `crm-catalog`, `app-events`,
  `node-list-picker`, `app-node-ui`) read the nodes from the real manifests
  (`test/helpers/app-manifests.ts`).
- `app-ids-automations-hooks.test.ts`: `shared.tsx`, `node-catalog.ts`,
  `canvas-editor.tsx`, `automations-list.tsx` and `run-detail.tsx` left the
  allowlist.

### Verified

Unit tests and the web type-check. Not exercised on a real instance: the picker,
run screens and reference page drawn in a browser against an install with and
without Places, CRM and Game servers.
