# BUG-0175: A set menu's dish names were cut off mid-word on a phone

- Area: Hospitality, order screen (set menu picker)
- Status: Fixed
- Reported: 2026-12-01 (browser walk of a service day before a venue's first day)

## Seen

Taking a "Menú del día" on a 360 px handheld, each course showed its dishes as
two buttons per row. A dish with a normal Spanish name ("Tosta de sardina
ahumada con tomate rallado") was cut at the button edge, mid-word and with no
ellipsis, so the waiter could not tell two similar dishes apart.

## Cause

The dish name carries `line-clamp-2` so it can take two lines, but it sits in
the design system's `Button`, which sets `white-space: nowrap`. The name
inherited it, never wrapped, and the clamp only hid the overflow.

## Changed

`dashboard/apps/hospitality/src/screens/set-menu-picker.tsx`: the name gets
`whitespace-normal`. The same rule applied to every other two-line clamp in the
hospitality screens (product tiles in service and the menu, order lines, report
notes), so none of them depends on its parent's wrapping.

## Test

`dashboard/apps/web/test/hospitality/screens/set-menu-picker.test.tsx`: the dish
name wraps, and no hospitality screen clamps text to lines without
`whitespace-normal`. Verified in headless Chrome at 360 px: no clipped dish
names in the picker.
