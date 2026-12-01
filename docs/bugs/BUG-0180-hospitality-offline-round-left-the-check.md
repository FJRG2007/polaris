# BUG-0180: A round sent with no network left the check, and going back to the table opened a second one

- Area: Hospitality, service screen, offline queue
- Status: Fixed
- Reported: 2026-12-01 (browser walk of a service day before a venue's first day)

## Seen

With the venue's network down, a waiter opened a free table, added a dish and
tapped Send. The round went into the device's queue, as designed, but:

- The check emptied: "Pedido (0)", "No lines yet" and a total of 0,00 €, with
  only the banner saying something was waiting. Read at a busy table, that is a
  round that vanished, and the obvious next move is to take it again, which
  sends it twice once the network is back.
- Going back to the same table showed it empty again, and the next round
  opened a new check with a new id, so the table ended up with two checks once
  the queue went out.

## Changed

- `dashboard/apps/hospitality/src/screens/offline.ts`: the queue hands the
  screen the operations it still holds, besides their count.
- `dashboard/apps/hospitality/src/model/offline-queue.ts`: `queuedForCheck`
  picks out a check's share - the order a table was opened as offline, and the
  lines added to it and not delivered.
- `dashboard/apps/hospitality/src/screens/service-screen.tsx`: those lines stay
  on the check, marked "Sin enviar", counted in "Pedido (n)" and in the total;
  a table opened offline keeps that order's id, so the next round joins it.
- Test: `dashboard/apps/web/test/hospitality/model/offline-check.test.ts`.

## Not covered

The floor plan still draws a table opened offline as free on other devices and
on this one, since the server has not heard of the check yet.
