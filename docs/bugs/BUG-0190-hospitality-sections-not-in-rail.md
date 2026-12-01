# BUG-0190: Hospitality listed its screens inside the page instead of in Polaris' sidebar

- Area: Hospitality; navigation
- Status: Fixed
- Reported: 2026-12-01 (owner, on the bar that runs it)

## Seen

Hospitality drew its fourteen screens - Service, Kitchen, Pass, Pickup,
Delivery, Bookings, Customer screen, Register, Reports, Clock, Stock, Customers,
Menu, Devices - as a strip of its own at the top of the page, which on a phone
became a long list to scroll sideways through before the work. Every other app
puts its screens in Polaris' own left rail and the phone drawer; Hospitality's
rail held nothing.

## Cause

The screens were declared in the app's page (`TABS` in
`routes/hospitality/[[...path]]/page.tsx`) and drawn by `TabFrame`
(`screens/frame.tsx`). `APP_SECTIONS` in `apps/web/src/lib/apps.ts`, which the
rail, the phone drawer, search and the launcher read, had no `hospitality`
entry. The manifest's own `sections` never reach the rail for Hospitality: it is
built into the image and uses core tables, so the published catalog does not
file its sections (`runtimeViews`), the same as CRM, whose screens are in
`APP_SECTIONS`.

## Changed

- `apps/web/src/lib/apps.ts`: `APP_SECTIONS.hospitality` lists the fourteen
  screens with an icon each, one route each under `/hospitality`; Register,
  Reports, Stock, Customers and Devices carry `needs: "hospitality.manage"`, so a
  waiter's rail leaves them out, as the page already refused them.
- `apps/web/messages/{en-US,es-ES}/nav.json`: the rail labels in both languages.
- `apps/hospitality/src/screens/sections.ts`: the route table the page serves
  (`HOSPITALITY_SCREENS`), held to the rail list by a test.
- `screens/frame.tsx`: `TabFrame` draws no list of screens; one fixed line holds
  the screen's name, its hint and the View button.
- Linked devices (`/hospitality-link`) are unchanged: they run outside the
  dashboard shell, full screen, with their role's own switch (or none for the
  kiosk and a single-screen role).

## Verified

- `test/hospitality/screens/sidebar-sections.test.tsx`: the rail lists exactly
  the fourteen routes the page serves, each with an icon and an en-US and es-ES
  label; only the five manager screens are gated; every route renders its own
  screen with no navigation of its own; a waiter gets a 404 on a manager screen.
- `touch-targets.test.ts` now asserts the frame has no strip of its own.

## Not verified

- The rail and phone drawer rendered against a live dashboard: Docker is not
  available on the development machine, and the headless walk stubs the server.
- es-ES: the rail says "Dispositivos" for Devices (the label Polaris already uses
  elsewhere), where the page itself says "Equipos".

## If it comes back

A screen missing from the rail: check `APP_SECTIONS.hospitality` against
`HOSPITALITY_SCREENS`; the test fails when they differ.
