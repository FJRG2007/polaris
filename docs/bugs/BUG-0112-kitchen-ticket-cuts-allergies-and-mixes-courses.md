# BUG-0112: The kitchen ticket cuts off allergies and mixes courses

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

On the kitchen screen (headless Chromium, 1920x1080 TV) a ticket with several
declared allergies showed "Allergy: Gluten, Milk, Eg..." - the rest cut off by
an ellipsis. Dish names were cut the same way, a fired second course sat mixed
in one list with the first, and body text was about 15 px: small to read from
two or three meters.

## Cause

`AllergyBanner` and `ClashMark` (`dashboard/apps/hospitality/src/screens/allergy-banner.tsx`)
truncated their text to one line; `KitchenScreen` truncated dish names, drew
the ticket's lines flat, and used the same type size at every width.

## Changed

- Allergy band and dish warning wrap instead of truncating; dish names wrap.
- A ticket that holds more than one course shows a heading per course
  (`byCourse`, `courseKey` in `model/courses.ts`). Held courses stay pending on
  the check and never reach the kitchen until fired, so nothing else changes.
- From 1536 px wide (2xl) the ticket type grows: table 30 px, dish 24 px,
  modifiers and notes 20 px, "All ready" 56 px tall.
- Test: `test/hospitality/screens/kitchen-screen.test.tsx`, `test/hospitality/model/courses.test.ts`.
