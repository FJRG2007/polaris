# BUG-0226: A check with nothing on it could not be closed from Pay

- Area: Hospitality, payment
- Status: Fixed
- Reported: 2026-12-01 (owner, again on "Pay 0.00" after BUG-0198)

## Seen

The pay dialog read "Pay 0.00", amount due 0.00, and under the split buttons
only "Tap what this person is paying for." No button took a payment or closed
the check, so the table stayed open while the bar was waiting to use it.

## Cause

BUG-0198 let a check close with nothing to pay only when it still had lines
(everything given away). A check with no lines at all - a table opened by
mistake, or every line removed - fell through to the split-by-item hint, and the
dialog's pay handler refused a payment of 0 on it, as does the server.

## Changed

- `dashboard/apps/hospitality/src/screens/till-screen.tsx`: with no lines on the
  check, the pay dialog offers "Close empty check", which voids it the same way
  the till's "close empty" already did (nothing fired, so no reason or approval).
- Messages: `pay.closeEmpty` in en-US and es-ES.
- Test: `dashboard/apps/web/test/hospitality/screens/pay-empty-check.test.tsx`.

## Verified

CI runs the dialog test. Not tried on the venue's devices.
