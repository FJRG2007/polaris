# BUG-0195: A hospitality venue could not add more rooms than its sample one

- Area: Hospitality, service floor
- Status: Fixed
- Reported: 2026-12-01 (a bar setting up its dining room, terrace and bar)

## Seen

Edit floor renamed the room on screen and added tables to it, and nothing
else. There was no way to add a second room (a terrace, the bar, upstairs), so
a venue stayed on the single sample room. The price areas said "Add rooms on
the floor plan first", which the floor plan did not offer.

## Changed

- `dashboard/apps/hospitality/src/lib/rooms.ts`, `src/actions/rooms.ts`,
  `src/model/room-schemas.ts`: add, order and delete rooms, for
  `hospitality.manage` only, validated and audited (`room.add`, `room.order`,
  `room.delete`). A room whose table has an open check is not deleted and the
  refusal names the table; a venue's last room is never deleted.
- `dashboard/apps/hospitality/src/screens/room-tools.tsx`, `service-screen.tsx`:
  in Edit floor, Add room (empty name, optionally with the tables of the room on
  screen), move left or right, and Delete room behind a confirmation. A venue
  with no room offers Add room; an empty room offers Add table.
- `dashboard/apps/hospitality/src/screens/pricing-panel.tsx`: with no rooms,
  the price areas link to Edit floor (`/hospitality?floor=edit`).
- Tests: `dashboard/apps/web/test/hospitality/lib/rooms.test.ts`,
  `dashboard/apps/web/test/hospitality/screens/room-tools.test.tsx`.
