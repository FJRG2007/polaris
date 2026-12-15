# BUG-0400 - A right-click anywhere in a device plugin's editor opened "Find an action"

- Reported: 2026-12-15 (owner)
- Area: Device plugins; right-click menus
- Status: Fixed, watching
- Where: `dashboard/packages/ui/src/lib/row-context-menu.ts` (`rowMenuTrigger`)

## What was seen

In a device plugin's editor, a right-click on empty space opened the selected
control's action picker, with its "Find an action" search, wherever it was.

## Cause

Right-click opens a row's three-dot menu in every list, and a list drawn as
plain boxes was recognized by "an element holding one menu trigger beside a
sibling holding one". The editor's panel holds one menu (the action picker)
beside the header, which holds one too (the settings file menu), so the whole
panel counted as a row and every right-click in it opened the picker.

## Fix

A box only counts as a row beside a sibling of the same tag whose one trigger
is reached through the same elements, the way rows drawn from one template
are. Two parts of a page are not; a right-click on empty space there gets the
app's usual answer (nothing) again.

## Verification

- `dashboard/packages/ui/test/row-context-menu.test.tsx`:
  `finds nothing between two parts of a page that each hold one menu`, and
  the existing row cases still pass.
- Not checked in a browser against the real editor page.
