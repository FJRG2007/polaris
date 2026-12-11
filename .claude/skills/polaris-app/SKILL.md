---
name: polaris-app
description: Procedure for creating or changing an optional Polaris app under dashboard/apps/* (arcade, calendar, cloud-servers, crm, finance, game-servers, hospitality, places, remote-desktops, security-scans, status-pages, translate, or a new one) - its manifest (polaris.catalog in package.json), permissions, automations, MCP tools, API routes, launcher, chat, settings, widgets, i18n, migrations and bundle. Use whenever a change adds, edits or removes files in an app package, edits an app's package.json polaris section, or is tempted to name an app inside dashboard/apps/web/src or dashboard/packages.
---

# Polaris app

Follow `docs/building-apps.md`. It is the contract; this skill is the short
version.

1. Every surface is a required key in `polaris.catalog`. Declare it, empty
   (`[]` or `null`) when the app adds nothing there. The list and the check are
   in `dashboard/scripts/app-manifest-rules.mjs`; the guide's table names each.
2. Core never names the app. No id, route prefix, permission key or i18n
   namespace of an app in `dashboard/apps/web/src` or `dashboard/packages/*`
   (except `app-host`). If core needs to know something, the app declares it
   and the host reads it from the manifest.
3. Words: en-US and es-ES for everything the manifest shows; screen words in
   the app's own `messages/`.
4. Permissions in `permissionDefs` under the app's id, checked on every route,
   action and tool. Never rename a shipped key, route, setting or tool name.
5. Data in `app_<id>` through `migrations/`; never core's Prisma schema.
6. Bundle: import only your files, `@polaris/app-host` and packages.
7. After a shell field changes, run `node scripts/app-catalog.mjs --bundled` in
   `dashboard/` and commit `bundled-apps.generated.json`.

## Checks before pushing

From `dashboard/`:

```sh
node packages/app-host/bundler/build.mjs <scratch>/bundles
node --test scripts/test/app-manifest-rules.test.mjs scripts/test/app-catalog.test.mjs
```

From `dashboard/apps/web/`:

```sh
npx vitest run test/build test/apps --maxWorkers=2
npx tsc --noEmit -p tsconfig.typecheck.json
```

A failing guard is fixed by moving the thing into the app's manifest, never by
adding an allowlist line. Per-app updates and clean uninstall follow the
contract in the guide.
