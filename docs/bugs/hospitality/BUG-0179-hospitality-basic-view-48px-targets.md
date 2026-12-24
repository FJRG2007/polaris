# BUG-0179: Hospitality's basic view drew the search, category chips, refund lines and dialog close at 48 px

- Area: Hospitality, basic view
- Status: Fixed
- Reported: 2026-12-01 (browser walk of a service day before a venue's first day)

## Seen

The basic view promises 56 px targets for staff who tap with a thumb on a
moving shift. Measured at 360 px and 1280 px:

- The product search field: 48 px tall on the service and menu screens.
- The category chips on the menu screen: 48 px tall.
- The lines to pick in a refund by line: 48 px tall.
- The close button of every dialog: 48 x 48 px.
- The lines to pick when paying by item or by seat, and a booking's phone
  number on the reservations screen: 44 px tall.

## Changed

- `dashboard/apps/hospitality/src/screens/touch.ts`: in the basic view only, the
  dialog close is 56 x 56 px with room for it beside the title, and anything
  marked `data-hosp-tap` is at least 56 px tall. Touch mode and the standard view
  are unchanged.
- `product-search.tsx`, `menu-screen.tsx`, `paid-checks.tsx`, `till-screen.tsx`,
  `reservations-screen.tsx`: the search field, the category chip, the refund
  line, the line to pay and the phone link carry `data-hosp-tap`.
- Test: `dashboard/apps/web/test/hospitality/screens/touch-targets.test.ts`.
