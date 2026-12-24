# BUG-0202: Hospitality's settings were hidden under the menu's "..."

- Area: Hospitality; navigation, venue settings
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

The venue's settings (taxes, payments, invoicing, staff, printers, the guest
menu link) opened only from Menu, then the "..." button, then "Taxes and
currency", as one long dialog. An owner looking for "Ajustes" or
"Configuración" in the sidebar found nothing.

## Cause

Since BUG-0190 Hospitality's screens are entries of Polaris' rail
(`APP_SECTIONS.hospitality` in `apps/web/src/lib/apps.ts`, served by
`HOSPITALITY_SCREENS` in `src/screens/sections.ts`). Settings was never one of
them: it was a dialog of the menu screen only.

## Changed

- `apps/web/src/lib/apps.ts`: a Settings entry ("Ajustes" in es-ES, the label
  Polaris already uses) at `/hospitality/settings`, with
  `needs: "hospitality.manage"`, the permission `saveVenueAction` checks, so a
  waiter's rail leaves it out.
- `src/screens/sections.ts`: the route, marked `manager`, so the page answers a
  waiter with a 404 as it does for the register.
- `src/screens/settings-screen.tsx`: the page. It draws the cached menu at once
  and refreshes it, offers the venue picker when there are several, shows the
  first-run setup when there is no venue yet, and a retry when the first load
  fails.
- `src/screens/venue-settings.tsx`: the settings are one component drawn as the
  dialog (the menu's "..." keeps it, now titled "Venue settings") or as the
  page, where Save is pinned at the bottom and enabled only once something
  differs from what was last saved.

## Verified

- `test/hospitality/screens/sidebar-sections.test.tsx`: the rail lists fifteen
  screens matching the page's routes, Settings among the manager-only ones with
  an en-US and es-ES label, and the route renders its own screen.
- `test/hospitality/screens/venue-settings-page.test.tsx`: the page loads the
  venue, holds Save until a change, saves, and offers the picker with two
  venues.

## Not verified

- The rail entry rendered in a live dashboard: Docker is not available on the
  development machine.

## If it comes back

A Settings entry missing from the rail: check the person has
`hospitality.manage`, then `APP_SECTIONS.hospitality` against
`HOSPITALITY_SCREENS`; the test fails when they differ.
