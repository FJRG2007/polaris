# BUG-0368: An even split charged each guest a different amount

- Area: Hospitality, till
- Status: Fixed, watching (PR #1516)
- Reported: 2026-12-10
- Where: `dashboard/apps/hospitality/src/screens/till-screen.tsx`,
  `dashboard/apps/hospitality/src/model/pricing.ts`

## What happened

- "Even" always started at 2 people. The pay dialog closes after each partial
  payment, so reopening it split what was left in 2 again: 4 guests on 100.00
  paid 25.00, then 37.50, then 18.75.

## Cause

- The number of parts lived only in the dialog's state, and the share was
  computed from what was left with no memory of how many had paid.

## What was changed

- The count starts from the check's covers.
- `evenShare` reads the progress from the check itself (what was paid, in whole
  shares), so every guest pays the same share on any device and the last pays
  exactly what is left. The dialog shows how many have paid, and the count
  cannot go below them.
- Tests in `dashboard/apps/web/test/hospitality/model/pricing.test.ts`.
