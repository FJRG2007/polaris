# BUG-0217: Someone on the staff could not be changed once added

- Area: Hospitality; venue settings, staff and PINs
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

The staff list and the PIN list in the venue settings offered Add and Remove
only. A typo in a waiter's name, a role that changed, or a PIN somebody forgot
meant removing the person and adding them again, which leaves the first row on
the audit trail as someone who left.

## Cause

There was no update path: `lib/staff.ts` had `addServer`/`addManager` and
`removeServer`/`removeManager`, and the panels drew a row with only a delete
button.

## Changed

- `src/model/order-schemas.ts`: `staffEditInput` - name, role (`PIN_ROLES`),
  an optional new PIN with the same rules as adding one (4-8 digits, no
  repeated or sequential digits), and `clearPin`, never both.
- `src/lib/staff.ts`: `editStaff` updates name, role and, when typed, the PIN
  hash; a new PIN is checked against everyone else active at the venue
  (`managers.pinTaken`), the person's own PIN is accepted again. The trail gets
  `staff.edit` with before/after name and role and whether the PIN was
  changed, kept or removed - never the PIN.
- `src/actions/orders.ts`: `editStaffAction`, validated with zod, behind
  `hospitality.manage` like the add and remove actions.
- `src/screens/staff-row-editor.tsx`: the row opens in place (the lists already
  sit inside the settings dialog, so no second dialog): Save stays off until
  something differs, a blank PIN keeps theirs, "Remove their PIN" is offered
  only where the venue does not require one. Used by `staff-panel.tsx` and
  `managers-panel.tsx`.

## Verified

- `apps/web/test/hospitality/lib/staff-edit.test.ts`: rename and role change
  keep the PIN, a new PIN is hashed and never on the trail, a PIN another
  person has is refused, the own PIN is accepted, clearing works, a removed
  person is refused, and the schema refuses easy PINs.
- `apps/web/test/hospitality/screens/menu-staff-editing.test.tsx`: the row
  holds Save until a change, flags an easy PIN, saves with Enter, and hides
  "Remove their PIN" where a PIN is required.

## Not verified

- Against a live dashboard and database: Docker is not available on the
  development machine.

## If it comes back

A PIN refused as taken when nobody seems to have it: `refuseTakenPin` compares
every active person at the same venue except the one being edited; look for a
second active row for the same person.
