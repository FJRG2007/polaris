# BUG-0107: A waiter's handheld can open the kitchen screen and every other device screen

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

A linked waiter PDA showed the Kitchen, Pickup, Bookings and Customer screen
tabs, and could open and use all of them.

## Cause

A linked device had one kind: anything `hospitality.use` allowed. The tabs
were a fixed list in `DeviceWork`
(`dashboard/apps/hospitality/src/screens/device-screens.tsx`) and every
`hospitality.use` action accepted any device of the venue (`actorFor` in
`lib/outcome.ts`). The `role` column existed but nothing read it.

## Changed

- Devices have a role, as Toast, Square for Restaurants and Lightspeed split
  them: waiter handheld, POS terminal, kitchen screen, customer screen
  (`model/device-roles.ts`). Each role lists the kinds of work it may do.
- `outcome("hospitality.use", work, capability)` must name the kind of work
  (an overload makes it a type error not to), and a device whose role lacks
  it is refused before anything is read. A signed-in person is judged by
  their Polaris permission as before.
- The device shows only its role's screens and hides the buttons its role
  cannot use (reopen and walk-out on a handheld, collect on the customer
  screen).
- The Devices tab picks the role when linking and changes it per row.
- Migration `20290114000100_hospitality_device_roles`: existing devices
  become what they already were (`terminal` -> `pos`, `display` -> `kds`);
  the code reads the old names the same way, so a row it did not reach still
  works. The reverse statements are in the migration's header.

## Verified

- `test/hospitality/lib/device-roles-enforced.test.ts`: a handheld calling
  `readKitchenAction` is refused and nothing is read; a kitchen screen (and an
  old `display` row) is let in; a customer screen is refused a payment.
- `test/hospitality/screens/device-work.test.tsx`: a handheld has no Kitchen
  tab even when it remembered it; a kitchen screen opens on the tickets.
- `test/hospitality/model/device-roles.test.ts`.

## Not verified

The migration against PostgreSQL (none on this machine).

## Note

A venue that used a device linked before roles as its kitchen screen while it
was a `terminal` sees it as a POS terminal, which has no kitchen screen: switch
its role to Kitchen screen on the Devices tab.
