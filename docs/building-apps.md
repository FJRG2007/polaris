# Building a Polaris app

The step-by-step guide for creating or changing an optional app under
`dashboard/apps/<app>`. Read [app-boundaries.md](app-boundaries.md) first: the
default answer to "should this be an app" is no.

The rule this guide enforces: **an optional app brings everything through its
own manifest, and core never names it.** Core is `dashboard/apps/web/src` and
every package under `dashboard/packages` except the host contract
(`packages/app-host`). If a feature only works because core lists your app, it
stops working on the day someone installs an app nobody listed, and it cannot
reach an install without a Polaris update.

Related contracts: [app-bundles-contract.md](app-bundles-contract.md) (host API
versions), [addons-delivery.md](addons-delivery.md) (the published catalog,
app-owned data).

## Checklist

1. Scaffold the package (below) and declare every surface in the manifest.
2. Put every word in the app's own catalogs, en-US and es-ES.
3. Declare the permissions it owns in `permissionDefs` and check them on every
   route, action and tool.
4. Keep its tables in its own schema (`migrations/`), never in core's Prisma
   schema.
5. Keep the bundle split clean: client modules, server actions, imports only
   from `@polaris/app-host` and packages.
6. Add the tests listed in [Tests](#tests).
7. Run the bundler and the build guards (below). Do not add a line to any
   allowlist to make them pass.

## Scaffold

```text
dashboard/apps/<app>/
    package.json          name @polaris-app/<app>, version, polaris manifest
    tsconfig.json
    CHANGELOG.md          first item is the update note people see
    messages/
        index.ts          defineCatalogs({ "en-US": ..., "es-ES": ... })
        en-US/index.ts    the source catalog; its top-level keys are your namespaces
        es-ES/index.ts
    migrations/           NNNN_name.sql, applied in name order (if it keeps data)
    src/
        lib/<app>-extension.ts   the AppExtension the host loads
        lib/i18n.ts              your translator, from host.i18nRequest
        routes/                  pages and route handlers, by the path they answer
        routes/api/<app>/...     your developer API, if any
```

`package.json` carries the `polaris` section: `id`, `extension`
(`src/lib/<app>-extension.ts#<export>`), optional `hostApi`, `assets`,
`integrations` and `catalog`. Copy an existing app (Hospitality is the most
complete) rather than starting empty.

## Manifest

Every key below is **required** in `polaris.catalog`. An empty list (or `null`
for a single page) says "this app adds nothing here"; a missing key fails the
build. The check is `dashboard/scripts/app-manifest-rules.mjs`, run by the
bundler (`packages/app-host/bundler/build.mjs`) and the catalog writer
(`scripts/app-catalog.mjs`). The deep shape of each field is the dashboard's
own schema (`apps/web/src/lib/apps/runtime-catalog-schema.ts`), checked against
every app by `apps/web/test/apps/bundled-apps.test.ts`.

The check runs at build and publish time only. An install reads published
entries with the runtime schema, which defaults what is missing, so a bundle
published before these rules keeps loading.

| Surface                                                                             | Key                                                   | Section                                                           |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| Name, summary, description                                                          | `name`, `summary`, `description`                      | [Words and i18n](#words-and-i18n)                                 |
| Store entry                                                                         | `category`, `keywords`, `icon`, `opensAt`, `store`    | [Catalog entry](#catalog-entry)                                   |
| Rail and switcher                                                                   | `nav` (object or `null`)                              | [Nav and sections](#nav-and-sections)                             |
| Screens in search and the launcher                                                  | `sections`                                            | [Nav and sections](#nav-and-sections)                             |
| Admin settings                                                                      | `settingsAt` (path or `null`)                         | [Settings](#settings)                                             |
| Per-person settings                                                                 | `userSettingsAt` (`null` for now)                     | [Settings](#settings)                                             |
| Permissions, API key and MCP scopes                                                 | `permissions`, `permissionDefs`                       | [Permissions](#permissions)                                       |
| Automation triggers, steps, nodes                                                   | `events`, `automationSteps`, `automationNodes`        | [Automations](#automations)                                       |
| Notification kinds                                                                  | `notificationKinds`                                   | [Notifications](#notifications)                                   |
| MCP tools, search, resources, prompts                                               | `mcpTools`, `mcpSearch`, `mcpResources`, `mcpPrompts` | [MCP and Polar](#mcp-and-polar)                                   |
| Polar tools                                                                         | `polarTools` (`[]`)                                   | [MCP and Polar](#mcp-and-polar)                                   |
| Developer API routes                                                                | `apiRoutes`                                           | [Developer API](#developer-api)                                   |
| Launcher commands                                                                   | `launcherCommands`                                    | [Launcher and search](#launcher-and-search)                       |
| Widgets, Deck actions, nodes with settings, export/import, favorites, record search | `provides`                                            | [Bundle surfaces](#bundle-surfaces)                               |
| Chat slash commands, message components                                             | `chatCommands`, `chatComponents` (`[]`)               | [Chat](#chat)                                                     |
| Deep links, audit types                                                             | `deepLinks`, `auditTypes` (`[]`)                      | [Surfaces without a host reader](#surfaces-without-a-host-reader) |

`polaris.integrations` is required too ([Integrations](#integrations)).

A failure names the app, the key and the section:

```text
app manifest incomplete:
  - @polaris-app/bakery (bakery): polaris.catalog.mcpTools is missing - declare it explicitly, a list (may be empty). See docs/building-apps.md#mcp-and-polar
```

### Splitting a large manifest

`polaris` may be written inline or across files beside `package.json`; the
bundler, the catalog writer and the image's copy all read it through
`scripts/app-package.mjs` and see the same object either way. Hosts only ever
receive the assembled result, so an app can be split without a host update.

- `{ "$ref": "manifest/catalog/mcpTools.json" }` anywhere in `polaris` is
  replaced by that file (relative to the app, `.json`, and under its
  `manifest/` folder - the one place `app-only-publish.mjs` treats a change as
  the manifest rather than the app's own code).
- `"locales": "manifest/locales"` names a folder of flat `<locale>.json` files
  (`{ "key": "text" }`, the way VS Code's `package.nls.<locale>.json` and
  Chrome's `_locales` work). A string that is exactly `%key%` becomes the
  localized text from every file that has the key. en-US is required, and a key
  no manifest string uses is an error.
- Anything the app's own code reads by importing `package.json` (such as
  `orgPermissionDefs` or `shareSubjects`) stays inline: that import sees the
  file as written. A test holds this.
- `node scripts/app-manifest-split.mjs apps/<id> [--keep <key,...>]` splits an
  inline manifest and refuses to write unless the result assembles back to the
  same manifest.

## Words and i18n

- Every word the manifest shows (names, labels, descriptions, hints) is an
  object with `en-US` and `es-ES`. The build fails on a missing locale. Search
  `keywords` are exempt: they are matched, never shown.
- Screen words live in the app's own catalogs (`messages/`), loaded with
  `defineCatalogs` from `@polaris/core` and read through
  `host.i18nRequest.getLocale()`. Your namespaces are the top-level keys of
  `messages/en-US/index.ts`; core never defines a namespace with one of those
  names and never calls `useTranslations`/`getTranslations` with one.
- Same length in both languages where the layout is tight, and no raw keys on
  screen. See `dashboard/docs/i18n.md`.

## Catalog entry

`category`, `keywords`, `icon` (a name from `APP_ICONS` in
`lib/apps/bundled-apps.ts`), `opensAt` (the home page) and `store` (`released`,
`rank`, `featured`, `screenshots`, `replaces`; may be `{}`). Optional:
`capabilities`, `consent`, `uninstallWarning`, `minPolaris`. After changing any
shell field, run `node scripts/app-catalog.mjs --bundled` in `dashboard/` and
commit `bundled-apps.generated.json`; `bundled-apps.test.ts` fails while it is
stale.

## Nav and sections

- `nav`: the rail entry (`category`, `permission`, optional `id`, `label`,
  `description`, `after`, `notificationGroups`, `scopes`, `favorites`). `nav.permission`
  must be in `permissions`. `null` for an app with no rail entry of its own.
- `nav.id` is the switcher id when it differs from the app id (`games` for
  Game servers). Core reads it from here (`lib/app-aliases.ts`), never from a
  line of its own.
- `nav.scopes`: commit scopes that mean this app where they are not its id
  (`games` for Games), so the update changelog shows its logo beside them.
- `sections`: each screen (label, path, own `permission`, `keywords`, `icon`,
  `group`). They feed the rail, global search and the launcher.
- A section may name `limitFeature` (`<app>.<feature>`, one of
  `SCOPABLE_APPS`): it is left out for somebody whose access limit holds that
  feature nowhere. `<app>.house` leaves it out for anybody limited. Say the same
  as the page's own guard.
- Route moves are their own change: an app's top-level address is part of its
  contract with saved links.

## Settings

- `settingsAt`: the admin settings page, one of the app's own paths, drawn at
  Admin > Apps > the app > Settings. `null` when it has none.
- `userSettingsAt`: must be `null`. The host has no per-person settings page
  for apps yet; adding the reader is a host change first.
- Every setting needs a working default in code. A setting that only works
  once a value appears in `.env` is switched off on every install (see the
  repo's `CLAUDE.md`).

## Permissions

- `permissionDefs`: the permissions the app owns, `<id>.<action>`, with
  `label`, `hint` and `writes: true` where it changes data. They become roles
  editor rows, API key scopes and MCP scopes under the app's name, and are
  denied to minors until a guardian allows them.
- `orgPermissionDefs` (top level of `polaris`): what an organization's role
  may do in the app, `<id>.<action>`, with `label` and `area` in en-US and
  es-ES. `area` is the app's name: the organization role editor groups by
  app, one group per app, and a definition without it fails the build.
- `permissions`: every permission the app checks, its own and core's.
- Check them in the layout and in every route, server action and tool. The
  UI hides what the reader cannot use, from the same check.
- Keys never change once shipped. Stored roles, keys and grants name them.
- A permission is never added to core's `PERMISSIONS`, the key picker's
  tables, the MCP scope table, the minors tables or the policy templates.
  Some older apps' permissions are still there; they move out with their
  `permissionDefs` under the same key (see [Core backlog](#core-backlog)).

## Limits and suspensions

Both are optional keys of `polaris.catalog`.

- `limitDefs`: what an administrator can cap for an account, each
  `{ "id": "<app>.<name>", "kind": "count" | "activeCount", "label", "hint"? }`
  with localized words. They appear on Management > Users > Limits, and on groups
  and policies. A limit is only real where the app enforces it: create or switch
  on inside `host.limits.withRoom(userId, [{ limit, used }], write)` (host API
  1.33) and word a refusal with `host.limits.limitRefusal(caught)`.
- `suspendable`: `{ "areas": [], "scopes": [] }`. Present, an administrator can
  suspend one account from the app. `areas` are permission areas besides the
  app's id that are its own (`games`, `home`); a scope is
  `{ "id", "label", "permissions" }` naming a part of them. Enforcement is the
  permission check itself, so an app that checks its permissions needs no code.

## Automations

`events` (trigger events, typed `fields`, own `permission`), `automationSteps`
(cross-app actions with typed `fields` and `output`; the bundle's
`automationSteps` does the work) and `automationNodes` (the words and icon of
each node the bundle's `automationNodes` adds). Emit events with
`host.automations.emitOwnAppEvent`, only ones the manifest declared.

## Notifications

`notificationKinds`: `<id>.<kind>`, label, description, level, a target among
the app's own pages and defaults. Never critical; refused once the app is
uninstalled.

`notificationChannels` (optional, at most 8): ways of delivery the app adds
beside in-app and email. Each has an `id` (`camelCase`), a `label` (the toggle's
text), a `description`, the `rows` it can be switched on for (`chat.direct`,
`chat.rooms`), a `default` (the rows on until the account chooses) and optionally
`unavailable` (`message`, optional `action` with a `label` and a host `path`)
shown while it cannot be switched. The host draws it on those rows and stores it;
the app's extension answers `notificationSettingReady(channelId, userId)` when a
channel needs something first. An account that cannot open the app is offered a
channel only while that answer is yes, so whoever it already acts on can turn it
off. A choice the account already held names a host `binding` (today
`inGameMessages`); any other is kept in the host's own table and needs no setup.

## MCP and Polar

- `mcpTools` (`<id>_<name>`, own `permission` as the scope, typed `fields` and
  `output`), `mcpSearch`, `mcpResources`, `mcpPrompts`. The bundle's
  `mcpToolHandlers`, `mcpSearchHandlers` and `mcpResourceHandlers` do the
  work. Tool names never change once shipped.
- `polarTools` must be `[]`. Polar reaches apps through their MCP tools; there
  is no separate Polar tool list per app.
- Calendar, Game servers and Places still return MCP tools from bundle code
  (`AppExtension.mcpTools`); their manifests declare `[]`. Moving them into
  the manifest keeps every tool name.

## Developer API

`apiRoutes` lists every folder under `src/routes/api`, as `/api/<name>`. The
bundler fails when the two differ. A route authenticates with
`host.apiKeyAuth.authenticateApiKey(request)`, checks the scope it needs from
the app's own permissions and rate-limits per key. Document it under
`docs/developers/` (see `hospitality-api.md`).

## Launcher and search

`launcherCommands`: words that start a command, a label with `{value}`, and one
of the app's own pages with `{value}` once. Record search and favorites are
declared in `provides` and answered by the bundle.

## Bundle surfaces

`provides` names what the bundle adds to surfaces that are still code, and the
host drops anything undeclared for a delivered app:

| Key               | What                                                  | Bundle field      |
| ----------------- | ----------------------------------------------------- | ----------------- |
| `overviewCards`   | Overview widget kinds                                 | `overviewWidgets` |
| `deckActions`     | Stream Deck action ids                                | `deckActions`     |
| `automationNodes` | node types with their own settings                    | `automationNodes` |
| `backupSources`   | resource kinds in the whole-Polaris export and import | `backupSources`   |
| `favorites`       | whether it lists pinned items                         | `favorites`       |
| `searchRecords`   | whether search's `/records` asks it                   | `searchRecords`   |

All six keys are required. Keep them equal to what the extension returns.

## Chat

- `chatCommands`: slash commands (name, description, hint, own `permission`);
  the bundle's `chatCommandHandlers` answers.
- `chatComponents` must be `[]`: the host has no reader for app message
  components yet.

## Integrations

`polaris.integrations` (beside `catalog`) is how the app plugs into core's
shared surfaces: screen kinds for Polar's context, record words for pasted
links, notice targets, and `callControl` - the route a call asks when somebody
wants control of a screen shared in it - and `supportInvite`, the public route
the page behind a remote support link asks who sent it. `{}` when it plugs into
none. Read by `lib/apps/app-integrations.ts`.

## Surfaces without a host reader

`deepLinks`, `auditTypes`, `chatComponents`, `polarTools` and `userSettingsAt`
must be declared and must stay empty. Anything an app put there would be
silently ignored, so the build refuses it. To use one, add the host reader
first (a manifest field parsed by `runtime-catalog-schema.ts`, registered under
the app's id and permissions), raise the host API minor, then relax the rule in
`app-manifest-rules.mjs`.

## Data and migrations

- Tables live in the app's own Postgres schema, `app_<id>` (dashes become
  underscores). Point `polaris.assets.migrations` at `migrations/`; files are
  `NNNN_name.sql`, forward-only and additive (no DROP, TRUNCATE, RENAME, or
  DELETE without WHERE), and touch only the app's schema.
- They apply before any of the app's code loads: on install, on every boot and
  when the bundle changes, once each, under an advisory lock. Read and write
  through `host.appData.openAppDatabase(id)`, parameters bound.
- Never add a model to core's Prisma schema. `coreTables: true` is legacy
  (Hospitality); its move to `app_hospitality` is being built on
  `feat/per-app-updates-clean-uninstall`.

## Bundle split

- A `"use client"` module goes to the browser half; a `"use server"` module
  becomes calls forwarded to the server half; everything else is server code.
- Import only your own files, `@polaris/app-host` and packages. Never a path
  into `apps/web`: that module is not there on an install
  (`test/build/app-packages.test.ts`).
- Core never imports the app either; it asks the extension registry.
- Shared libraries (React, Next, zod, `@polaris/*`) are referenced, never
  bundled. A new host service you need means a host API minor bump in the same
  change ([app-bundles-contract.md](app-bundles-contract.md)).

## Tests

Put them under `dashboard/apps/web/test/apps/` named after the app
(`<app>-*.test.ts`), or in the app package where it already has tests.

- Every route, action and tool refuses a reader without the permission.
- Each manifest event, step, tool and command against its handler: input
  checked, output matches the declared shape.
- The manifest guards, which already cover every app: `bundled-apps.test.ts`
  (shapes, generated copy), `scripts/test/app-manifest-rules.test.mjs`
  (every surface declared), `scripts/test/app-package.test.mjs` (a split
  manifest assembles back to the same one written inline),
  `test/build/app-boundaries.test.ts` (core names no app),
  `app-permissions-not-in-core.test.ts`.
- Uninstall leaves nothing behind (see below), once that contract lands.

## Publishing and updates

- Merge to main. `dashboard-publish.yml` builds every bundle, pushes it to the
  dashboard's registry by digest, tags `latest-app-<id>` once the suites pass,
  then signs and uploads the app catalog. An installed Polaris reads it at
  runtime, so the app or a new version of it reaches installs without a
  Polaris update.
- Bump the app's `version` and add a `CHANGELOG.md` item only when shipped
  code changed. An unchanged app keeps its digest and is not downloaded again.
- Per-app updates and rollback (Settings -> Apps, one app at a time) are being
  built on `feat/per-app-updates-clean-uninstall`. The contract: an app updates
  alone when its host API is satisfied; a failed download, hash or load leaves
  the running build serving; `state.json` keeps the previous build for
  rollback.
- Never rename a permission key, setting key, route, MCP tool name or stored
  field. Add a new one and keep reading the old.

## Uninstall

Uninstalling must leave no trace, being built on
`feat/per-app-updates-clean-uninstall`. The contract an app follows today:

- Everything it stores is in `app_<id>` or in files it can name;
  `purgeInstallFiles` deletes the files when the data is deleted too.
- Its permissions, events, steps, kinds, tools and commands disappear with the
  manifest; stored grants stay inert and work again on reinstall.
- Nothing about it is left in core, which is what the guard below ensures.

## Core never names an app

`dashboard/apps/web/test/build/app-boundaries.test.ts` fails when core
mentions an optional app's id, a route prefix its bundle serves, a permission
its manifest checks, or one of its i18n namespaces. The tokens are read from
the app packages, never written by hand. What still names one is in
`test/build/app-names-in-core.allowlist.ts`, counted exactly with a reason;
the list only shrinks. The only lasting entries are host plumbing (the route
bridge each top-level route root needs, mirrors of the route tree) and words
that are not the app (`home`, a `calendar` connection flow).

When the guard fails on your change, move the thing into your manifest. If the
host has no reader for it, add the reader (see
[Surfaces without a host reader](#surfaces-without-a-host-reader)).

## Core backlog

Mentions still allowlisted, each with its mechanism, are listed in the
allowlist's reasons. The large groups:

- Permissions of Calendar, CRM, Translate, Status pages, Games, Game servers
  and Places still in core's `PERMISSIONS` and the tables typed over it. They
  move to each app's `permissionDefs` under the same keys, as Hospitality did
  (BUG-0227).
- Logos, setup presets, the phone bar and tours (BUG-0228 follow-ups).
- The Calendar and Places Overview cards (BUG-0229 part 2).
- Calendar, Game servers and Places MCP tools returned from bundle code.
