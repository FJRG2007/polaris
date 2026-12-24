# BUG-0228: Installable apps were drawn from lists in the dashboard, not from their own manifests

- Area: Apps, catalog, switcher, rail, store
- Status: Fixed for the catalog, switcher, rail and store; follow-ups listed below
- Reported: 2026-12-01 (app-boundary audit at origin/main 68989509d3)

## Seen

An app's manifest (`polaris.catalog` in `dashboard/apps/<app>/package.json`)
could declare its nav and its screens, and the dashboard ignored both for any
app the image already listed by hand. It is the scalability-bug class behind
Hospitality missing from Account > Assistants on an updated instance: a fixed
list of apps in core, where an app outside the list silently goes missing.

## Cause

- `apps/web/src/lib/apps/runtime-apps.ts:88-122`: `registerRuntimeApps` skipped
  the manifest's `sections` and `nav` whenever `APP_SECTIONS` or `POLARIS_APPS`
  already had the id ("baked wins", :91 and :108), and drew every runtime nav
  entry with the `Package` icon (:117).
- `apps/web/src/lib/apps/catalog.ts:307-476, 649, 1472`: the name, summary,
  description, icon, home and settings page of the ten workspace apps were
  written in the dashboard. Hospitality's entry carried the comment copied from
  Status pages (:360-363).
- `apps/web/src/lib/apps.ts:303-552`: their switcher entries;
  `:1466-1474` Hospitality's venue switch; `:1589, 1841-2022, 2227-2352` the
  screens of Game servers, Places, Calendar, CRM and Hospitality.
- `apps/web/src/lib/apps/marketplace-store.ts:39-51, 224-249`,
  `app-screenshots.ts:13-21`, `replaces.ts:92-96`: their store date, rank,
  featured row, captures and replaced products.
- `apps/web/src/app/(app)/apps/marketplace/uninstall-dialog.tsx:37-48`: the
  uninstall sentence of Game servers and Places.
- `apps/web/messages/*/catalog.json` `apps.<id>`: their words.

## Changed

- Each app's `polaris.catalog` now declares it all: names, summary and
  description in en-US and es-ES, `icon`, `opensAt`, `settingsAt`,
  `capabilities`, `consent`, `nav` (`id`, `label`, `description`, `after`,
  `notificationGroups`, `favorites`), `sections` (with `icon`, `group`,
  `permission`, `requiresApp`, `hidden`), `railSwitcher`, `store` (`released`,
  `rank`, `featured`, `screenshots`, `replaces`) and `uninstallWarning`.
- `dashboard/scripts/app-catalog.mjs --bundled` writes every app's copy into
  `apps/web/src/lib/apps/bundled-apps.generated.json`; `bundled-apps.ts` turns
  it into catalog entries, switcher entries (placed by `nav.after`, so the order
  is unchanged), screens and the rail switch. `catalog.ts`, `lib/apps.ts`, the
  store tables and the uninstall dialog read it and no longer name these apps.
- `registerRuntimeApps` draws a published app's icon by name and never lets a
  published entry replace an app the image carries; the image's copy is the
  app's own manifest. The published schema accepts the same section paths, icon
  names and release date, so publishing these manifests drops none of them.
- `app-words.ts` reads an app's own words before the `catalog` namespace;
  `catalog.json` no longer has entries for these apps.
- Tests: `dashboard/apps/web/test/apps/bundled-apps.test.ts` (generated copy in
  sync, order, Hospitality's rail and switch, store metadata, Spanish words) and
  `dashboard/apps/web/test/apps/app-boundary-catalog-guard.test.ts` (no
  surface names a bundled app beyond an exact allowlist with reasons).

## Not done here (allowlisted in the guard, with the mechanism named)

- Setup wizard and rail presets (`lib/setup/*`): a `presets` field.
- Logos (`components/app-mark.tsx`, `packages/ui/src/shell/app-logo.tsx`,
  `product-mark.tsx`): `assets.logo` served from the bundle.
- Phone bar first choices (`components/phone-tabs.tsx`): `phoneTab`.
- Tours (`lib/tours/registry.ts`): `tours`.
- Desktop launcher pages (`clients/desktop/src/main/launcher.ts`).
- `nav.json` `apps.<id>` and `labels.*`: the switcher's and rail's words are
  still drawn from the `nav` namespace, keyed by the English the manifest now
  also carries in Spanish; moving `useNavLabel` and `describe` to the manifest's
  words is the follow-up.
- A published app's `railSwitcher` is not read yet (only the image's copy is).

## Verified

Local: web typecheck, the catalog writer's tests and the app, rail, store and
navigation suites. Not exercised on a real instance: the switcher, rails and
store were not opened in a browser, and a published catalog carrying these
entries has not been read by an older install (the reader drops an entry it
cannot read on its own, which these older installs already carry baked in).
