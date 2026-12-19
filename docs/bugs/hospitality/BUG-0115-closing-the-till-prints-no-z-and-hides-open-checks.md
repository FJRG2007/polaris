# BUG-0115: Closing the till prints no Z and says nothing about open checks

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

The till's button reads "Close and print Z", but nothing printed: the close
only drew the Z on screen. With tables still eating, the till closed in one
tap without a word, and the Z did not say that checks were left open for the
next shift.

## Cause

`closeShift` (`dashboard/apps/hospitality/src/lib/till.ts`) closed the shift and
returned the report; no Z paper existed in `model/order-tickets.ts`, and the
till screen closed straight away whatever `checks` held.

## Changed

- `shiftTicket` builds the Z paper from the same report rows the screen shows,
  with counted, expected, short/over and the open checks passed on; text past
  the printer contract's 500 characters is cut instead of the paper refused.
- `closeShift` prints it on the till printer (key per shift, printed once);
  a printer that fails never undoes the close. It returns `carried` (count and
  amount left on the open checks) and stores it with the close.
- The Z screen says whether it printed and offers "Print again" (`reprintZ`,
  marked as a copy, with the open checks it closed with).
- With checks open, Close asks first: how many, how much, and that they pass to
  the next shift outside this Z.
- Tests: `test/hospitality/lib/close-with-open-checks.test.ts`,
  `test/hospitality/model/shift-ticket.test.ts`.
