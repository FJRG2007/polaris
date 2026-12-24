# BUG-0118: A long hospitality dialog title runs under the close button

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29 (QA, rendered at 360 px)

## Seen

A product with a long name ("Solomillo de cerdo ibérico al whisky con patatas
a lo pobre") opened its options dialog with the title's ellipsis drawn under
the close button, and the full name could not be read anywhere.

## Cause

BUG-0114 grew the dialog close button to 44 px on hospitality pages, but the
dialog header has no end padding, so a truncated title ran beneath it.

## Changed

- `screens/touch.ts` (`TOUCH_PAGE`): every dialog title on a hospitality page
  stops 36 px before the end (`pe-9`).
- `screens/order-dialogs.tsx`: the product dialog title carries the full name
  as its tooltip.
- Test: `test/hospitality/screens/touch-targets.test.ts` (BUG-0118 case).
