# BUG-0212: Hospitality's rail listed fifteen screens with no headings

- Area: Hospitality; navigation
- Status: Fixed
- Reported: 2026-12-01 (owner: "too many options together, they overwhelm without categories")

## Seen

Service, Kitchen, Pass, Pickup, Delivery, Bookings, Customer screen, Register,
Reports, Clock, Stock, Customers, Menu, Devices and Settings sat in one flat
list under "Hospitality", where other apps' rails group their screens under
headings.

## Cause

`APP_SECTIONS.hospitality` named no `group`, so the rail's `sectionGroups`
drew them all under the app's heading.

## Changed

- `apps/web/src/lib/apps.ts`: each Hospitality screen names a group, in the
  order POS back offices lay out front of house, kitchen, sales and back office:
  Floor (Service, Pickup, Delivery, Bookings, Customer screen), Kitchen
  (Kitchen, Pass), Sales (Register, Reports, Customers), Management (Menu,
  Stock, Clock), Administration (Devices, Settings).
- `apps/hospitality/src/screens/sections.ts`: the route table in the same order.
- `apps/web/messages/{en-US,es-ES}/nav.json`: Floor/Sala, Sales/Ventas,
  Administration/Administración (Kitchen/Cocina and Management/Gestión existed).
- Manager gating is per screen as before; a heading whose screens are all
  hidden is not drawn (a waiter sees Floor, Kitchen, Management).

## Verified

- `test/hospitality/screens/sidebar-sections.test.tsx`: the groups, their
  order and members, both languages, and a waiter's rail with no Sales or
  Administration heading.
