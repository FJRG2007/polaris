# BUG-0198: A check with nothing left to pay could not be closed

- Area: Hospitality, payment
- Status: Fixed
- Reported: 2026-12-01 (owner, on the pay dialog of a check showing 0.00)

## Seen

The pay dialog read "Pay 0.00", amount due 0.00, and under the split buttons
only "Tap what this person is paying for." There was no button to take payment
or close the check, so the table stayed open.

## Cause

A check whose total is 0 (everything given away with a 100% discount, an
invitation, or products without a price) had no way to close:

- the pay input took a payment of at least 1 cent (`amount: cents.min(1)`), and
  only a payment closes a check;
- the dialog drew the payment buttons only while something was due, and fell back
  to the split-by-item hint otherwise.

## Changed

- `dashboard/apps/hospitality/src/model/till-schemas.ts`: a payment of 0 is taken
  only as a plain closing - no tip, no change, no items, no tab.
- `dashboard/apps/hospitality/src/lib/till.ts`: a payment of 0 is refused unless
  nothing is left on the check (`orders.changed`: the device was looking at an
  old one); it stores no payment row, and the check closes with its ticket number
  and a total of 0.
- `dashboard/apps/hospitality/src/screens/till-screen.tsx`: with nothing left to
  pay, the dialog offers "Close check, nothing to pay" and hides the tip row.
- Tests: `dashboard/apps/web/test/hospitality/model/zero-check.test.ts`, and a
  case in `dashboard/apps/web/test/hospitality/real-db/service-flows.test.ts`
  (gated on a real database).

## Verified

CI runs the unit tests. The real-database case and the dialog in a browser were
not exercised here.

## If it returns

The order id, its lines with their discounts, and what the dialog showed as due.
