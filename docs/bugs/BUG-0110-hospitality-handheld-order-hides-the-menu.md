# BUG-0110: On a handheld the open order leaves no room for the menu

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

Opening a table on a 360x740 handheld left the product grid a strip about 40 px
tall (half a card), category chips cut to "Rac...", "Beb...", and every order
line cut to one letter ("S...") because a seat picker sat on each line. Course
and seat pickers were two stacked full-width rows, 32 px tall.

## Cause

In `OrderPanel` (`dashboard/apps/hospitality/src/screens/service-screen.tsx`)
the product grid had `min-h-0 flex-1` while the lines took up to 40% and the
header, chips and footer never shrank last; the chips were flex items that
shrink, and the per-line seat `Select` (w-24) was drawn at every width.

## Changed

- Product grid keeps at least `min-h-36` (two rows of cards); lines are capped
  at 30% and shrink first; header, chips and footer are `shrink-0`.
- Category chips no longer shrink (they scroll, full name up to `max-w-48`).
- Course and seat pickers share one row, 44 px tall; the kitchen station picker too.
- Below `sm` the per-line seat picker is hidden; the line's menu offers
  "Move to Seat N" instead, and the seat shows under the line name.
- New message `seats.moveTo` (en-US, es-ES).

## Verified

Headless Chromium render of the real screen at 360x680/740 and 1280x800 with
200 products and long Spanish names: chips readable, two rows of products,
line names readable, no target under 44 px.

## Not verified

A real handheld with the dashboard shell around it.
