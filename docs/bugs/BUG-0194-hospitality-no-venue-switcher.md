# BUG-0194: An owner of several venues had nowhere to choose between them

- Area: Hospitality; navigation
- Status: Fixed
- Reported: 2026-12-01 (owner)

## Seen

With more than one venue, the only way to change venue was a select on the
Menu screen (and one on Reports). Every other screen worked on whatever venue
that tab last picked, with nothing saying which, and there was no way to make a
second venue at all after the first-run setup.

## Cause

The venue lived in a tab-scoped cache key (`readCache("venue")`), written only
by the Menu and Reports pickers. Nothing in Polaris' rail named it, the address
did not carry it, and `seedSample` only ever made the first venue.

## Changed

- `apps/web/src/components/rail-switcher.tsx` + `APP_RAIL_SWITCHERS` in
  `lib/apps.ts`: a venue switcher at the top of Hospitality's rail and phone
  drawer (dropdown, searchable from 7 venues, "New venue" for a manager). The
  choice is `?venue=<id>` in the address; the rail's links carry it on; the last
  pick is kept per account in localStorage.
- `apps/hospitality/src/routes/api/hospitality/venue-switcher/route.ts`: the
  list. A linked device gets `locked` and no switcher.
- `screens/venue-choice.ts`, `model/venue-choice.ts`: every screen asks for
  address > remembered pick > server default; a device never takes either.
  Cached screen state is keyed per venue.
- `screens/new-venue.tsx`, `createVenueAction`, `catalog.createVenue`: name +
  country, preset currency and taxes, a first room of eight tables.
- The Menu screen's own picker is gone; the Reports picker moves the address.
- The server still resolves and refuses the venue on every action (`ownVenue`).

## Verified

- `test/navigation/venue-switcher.test.tsx`, `test/hospitality/screens/venue-choice.test.tsx`,
  `test/hospitality/lib/venue-switcher-route.test.ts`, plus updated
  `sidebar-sections`, `reports-venues`, `hospitality-rail`, `i18n/catalogs`.
- Rendered in headless Chrome (esbuild harness, real rail and tokens): the
  switcher at the top of the rail with its open list.

## Not verified

- Against a live dashboard and database (no Docker here); `createVenue` is
  tested through its action with the catalog mocked.

## Follow-up (2026-12-01): picked in the app bar

The owner asked for venues to be picked the way every other project is - a
Deploy project, a firewall scope, an Analytics site - rather than from a switch
at the top of the rail, which only Hospitality had.

- `apps/hospitality/src/screens/venue-picker.tsx`: the venue is chosen in the
  app bar beside the app switcher (`hostUi.headerPortal`, host API 1.6) through
  `PagedPicker`, and at the top of the page where the bar has no room. "New
  venue" is a fixed entry for a manager. A linked device sees its venue's name
  and no picker.
- `apps/hospitality/src/actions/venues.ts`, `lib/venue-picker.ts`: the picker's
  list (a page at a time, searched on the server) and the venue the open screen
  is on, both answered for the caller - a device only ever gets its own.
- The pick is kept per account in this tab (sessionStorage) and on this browser
  (localStorage), so rail links, which no longer carry `?venue=`, keep each tab
  on its own venue.
- Removed: `components/rail-switcher.tsx`, `APP_RAIL_SWITCHERS`, the manifest's
  `railSwitcher` and `/api/hospitality/venue-switcher`; no other app used them.
