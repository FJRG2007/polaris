# BUG-0476: Drag grips take a column, devices cannot be reordered or run together

- Area: Places, Overview
- Status: Fixed, not verified in a browser or on a phone
- Reported: 2026-12-25
- Where: dashboard/packages/ui/src/components/reorder-handle.tsx, dashboard/apps/places/src/screens/devices, dashboard/apps/web/src/app/(app)/home

## Seen

Overview cards kept an empty column left of the icon for a grip that showed on
hover, and dragging did not work on touch. Devices in Places could not be
reordered. Running two devices at once needed an automation.

## Cause

The grip was its own element using HTML drag and drop. Places stored no order.

## Changed

- The icon is the handle: it shows a grip on hover, moves with the arrow keys
  and drags after a long press on touch.
- Device order per person and place (`PlaceDeviceOrder`).
- Ctrl or Cmd click, or a long press, collects presses; "Run all" sends them in
  one server action and reports each result.
- `placeSceneActivation` was missing from the uninstall table list.
