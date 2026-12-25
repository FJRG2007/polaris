# BUG-0447: Router shows a skeleton for seconds before the stored equipment

- Area: Router
- Status: Fixed, watching
- Reported: 2026-12-24, by the owner
- Where: `dashboard/apps/web/src/app/(app)/router`, `dashboard/apps/web/src/app/(app)/vpn/use-vpn-read.ts`

## What happened

`/router` and `/router/equipment` showed a skeleton for 5 to 10 seconds before
even the names of the stored equipment appeared.

## Cause

Read from the code, not measured on the reporting install:

- The pages rendered no data. The equipment list, a single settings read, was
  asked for by the browser after hydration, so it waited for the scripts and for
  whatever else was already on the connection.
- The overview cards, the Linux machine screen, device policies and network
  access still read through server actions, which Next.js sends one at a time: a
  slow router held the controller's card behind it.
- A status read is several requests with their own timeouts and no limit on the
  whole, so a device that did not answer kept its card on a skeleton for longer
  than one timeout.

## Fix

- The Router pages render with the stored list; it is read again in the
  background.
- Those reads go over `/api/router/reads`, side by side.
- A screen waits 12 seconds for a device, then says it could not be reached.
- The last card, sites and adopted access points are kept for the tab's session
  and painted at once on a reload.

## Not verified

No router or controller was reached from the development machine. Covered by
component tests with reads that never answer.

## If it comes back

Take the server log's `polaris: router read <name> took <n> ms` and
`a network device was read in <n> ms` lines, and whether the names or only the
live parts were late.
