# BUG-0116: An item sold out while in the round loses the whole round

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

A waiter puts five items on a table; meanwhile the bar marks one of them sold
out. On Send the server refuses the round, the toast says "Something on it is
sold out", and all five items leave the screen. Nothing was sent: the waiter has
to remember the round, and does not know which item ran out.

## Cause

`send` in `dashboard/apps/hospitality/src/screens/service-screen.tsx` cleared
the drafts after `queue.submit` whatever the server answered, and
`addLines` (`lib/orders.ts`) refused with a sentence that named no product.

## Changed

- The round stays on the screen when its open or add is refused
  (`refusedAny`, `screens/offline.ts`; `submit` now also answers the refused
  operation ids).
- An item the loaded menu shows as sold out is marked "Sold out" on the round
  and Send names it before anything is sent.
- The server refuses with the item's name (`orders.soldOutNamed`); a product
  gone from the menu keeps the old sentence.
- Tests: `test/hospitality/lib/busy-service.test.ts` (also two waiters adding
  to one table at once: no line lost or doubled, totals exact),
  `test/hospitality/screens/sold-out-round.test.ts`.
