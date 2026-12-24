# BUG-0114: Hospitality targets are 28-32 px unless the screen reports a touch pointer

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

Rendered at 1366x768 and 1280x800 (fine pointer): category chips, Sold out,
Edit, every text field and select, the dialog close X, the section tabs, the
device row menu and the first-setup buttons were 28-36 px. Many touch POS
terminals report a fine pointer, so they got the small sizes. A category could
only be edited by double-click. On a handheld the device name column was 34 px
wide; the order footer took two rows.

## Cause

`TOUCH` (`dashboard/apps/hospitality/src/screens/touch.ts`) only applied on
`pointer: coarse`, and design-system fields and the dialog close are outside
its reach.

## Changed

- `TOUCH` is 44 px with any pointer, 56 px on coarse.
- New `TOUCH_PAGE` on the hospitality page and the device page lifts every
  field and dialog close (portals included) to 44 px.
- Category chips 44 px; the chosen category shows an Edit button; allergen
  chips and color swatches 44 px; section tabs 44 px.
- Devices: on a handheld the role picker moves under the name.
- Order footer on a handheld: Bill is its icon, so Pay and Send share one row.
- Floor plan: the scrolling quick-action row fades and shows a "Show more" arrow.
- Test: `test/hospitality/screens/touch-targets.test.ts`.
