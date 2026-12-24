# BUG-0227: Drive split into separate apps, and Hospitality missing from the permission pickers

- Area: Access; API keys, AI assistants (MCP), installed apps
- Status: Fixed, watching
- Reported: 2026-12-01 (owner)

## Seen

On an instance updated to the current `main`, with Hospitality installed:

- The permission picker of an API key and of a connected AI assistant
  (Account > Assistants > a connection) showed Drive's permissions as separate
  "apps": "Storage", "Sharing" and "Snippets".
- Account > Assistants had no Hospitality section at all, and an assistant
  connected through the Polaris MCP could not see or call any Hospitality tool.

## Cause

1. **Hospitality's manifest was never registered.** Its catalog entry declares
   `coreTables: true` (its tables live in the core schema). `appEntryFit`
   (`dashboard/apps/web/src/lib/apps/runtime-catalog-schema.ts:361` before this
   change) answered "needs a newer Polaris" for every entry with core tables,
   whatever the dashboard, so `runtimeViews` handed over no `mcpTools`,
   `permissionDefs`, events, steps, search, resources or Chat commands for it.
   `registerAppMcpTools` was never called for Hospitality,
   `manifestMcpTools("hospitality", ...)` (`lib/mcp/app-manifest-tools.ts`)
   returned nothing, `mcpTools()` listed no Hospitality tool, `scopesOf()` offered
   no Hospitality scope, and `editableScopes()` (what the connection form is
   offered, `lib/mcp/oauth/scopes.ts`) had nothing to file under it. The same
   entry is what Hospitality's automation steps, `polaris_search` provider, MCP
   resources and Chat commands were registered from, so all of them were dead
   too. Reproduced by `test/mcp/image-app-tools.test.ts` (fails with the old
   `appEntryFit`, 5 of 5).
2. **The app was also hard-coded in core**, so nothing noticed: `hospitality.use`
   and `hospitality.manage` were in core's `PERMISSIONS` and `PERMISSION_META`
   (`dashboard/packages/core/src/permissions.ts:34-35, 305-310`), in the key
   picker's `SCOPE_LABELS`, `SCOPE_HINTS` and `SCOPE_GROUPS`
   (`apps/web/src/lib/api-key-scopes.ts`), in `PERMISSION_CATEGORIES`
   (`lib/mcp/scope-table.ts`), in `MINOR_FLOOR`/`STAGE_PRESETS`
   (`packages/core/src/minors.ts`) and the read-only policy template
   (`packages/core/src/policy-templates.ts`). Because they were built in,
   `registerAppPermissions` dropped the manifest's own definitions as an attempt
   to take over a built-in area.
3. **Drive's areas were a hand list.** `SCOPE_GROUPS` filed Drive's permissions
   under "Storage", "Sharing" and "Snippets", while core files all of them under
   the one area "Drive".

## Changed

- `appEntryFit` takes the apps the image carries (`carried`): an entry with core
  tables runs where the image was built with that app, since its migrations
  ship in the same image (`runtime-catalog-schema.ts`).
- The bundler writes each app's catalog entry into the image's bundle index
  (`packages/app-host/bundler/build.mjs`, the same `catalogEntry` the published
  catalog uses), and the dashboard lists the published catalog plus every app
  the image carries that it does not name (`listedCatalog`/`catalogViews` in
  `lib/apps/runtime-catalog.ts`). An image's own apps register at boot even with
  no published catalog (offline, or before it arrives).
- Hospitality's permissions come only from its manifest: removed from core's
  `PERMISSIONS`/`PERMISSION_META`, the minors tables, the read-only template, the
  key picker's tables and the MCP categories. The manifest gained a `hint` per
  permission (and Spanish words), carried through `permissionDefs` into
  `permissionMeta().hint` and `scopeHint()`. The read-only template still denies
  `hospitality.manage` through its manifest's `writes: true`; a minor is denied
  both, as every app's own permission is.
- Stored grants are untouched: a role, key or connection holding
  `hospitality.*` keeps it (it is an app-scoped key now), it is inert while the
  app is not registered and works again the moment it is.
- The key picker offers only the permissions of installed apps
  (`installedScopes` in `lib/permission-presence.ts`), the same filter the roles
  editor uses; a key already holding another keeps it on save.
- Drive is one area, "Drive", in the key picker, the connection form and the
  connected-apps list.
- A guard test lists every optional app's permission, finer MCP scope and level
  area still hard-coded, so a new one fails CI.

## Verified

- `test/mcp/image-app-tools.test.ts`: from the image's index alone and with a
  published catalog, Hospitality's three MCP tools are listed and run through its
  handler behind `hospitality.use`, its area is offered with its own scopes,
  labels and hints come from the manifest, and none of it is offered once it is
  uninstalled. Fails on the old code.
- `test/mcp/oauth/scope-areas.test.ts`: every built-in permission is in exactly
  one area; Drive is one area; no "Storage"/"Sharing"/"Snippets"/"Files".
- `test/apps/runtime-permissions.test.ts`: a stored `hospitality.manage` grant
  is accepted, inert while unregistered and honored once registered.
- `test/apps/runtime-catalog.test.ts`: the real Hospitality entry runs where the
  image carries it and asks for an update where it does not.
- `test/apps/app-permissions-not-in-core.test.ts`: the guard.

## Not verified

- Not exercised on a running instance or in a container (no Docker on the
  development machine): the bundle index written by the image build, the boot
  registration and the two pickers on screen are covered by tests only.
- Translations of the role editor's area and permission names for Hospitality
  still come from the `admin` catalog keys; the manifest's own words are used
  where the catalog has none.

## If it comes back

Check what `/api/mcp` lists for `tools/list` with a key holding
`hospitality.use`, and whether the image's `app-bundles/index.json` carries a
`catalog` for the app.
