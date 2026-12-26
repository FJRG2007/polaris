# BUG-0489: Right-clicking a box or selected words in a presentation did nothing

- Area: Office, Presentations
- Status: Fixed, watching
- Reported: 2026-12-26, by the owner: the context menu on a selected text or object does not work
- Where: `dashboard/apps/web/src/app/(app)/office/p/[id]/canvas-menu.tsx`, `dashboard/apps/web/src/app/(app)/office/p/[id]/slides-editor.tsx`

## What happened

In the presentations editor a right-click on a selected box or on words being
typed showed nothing useful.

## Cause (confirmed in code)

The slide canvas had no menu of its own. The app-wide right-click handler took a
box for empty space, hid the browser's menu and showed nothing, and a right press
did not select the box. While typing, the app's field menu took the focus, and the
text box saves and closes on blur, so Cut and Paste had no field left.

## Fix

A slide menu: for boxes edit text, edit chart data, cut, copy, paste, duplicate,
bold, italic, underline, arrange, align, distribute, group, ungroup and delete; on
an empty slide paste, select all and new slide. A right-click selects what it
lands on and keeps a multi-selection. A field whose focus moves to Polaris's own
text menu is no longer treated as blurred, for every save-on-blur field in the
app. Shipped in #1945.

## Tests

`test/office/slide-context-menu.test.tsx`; `menu-shortcut-hints.test.ts` checks
that every key the menu prints is handled by the editor.

## Not verified

Not rendered in a real browser: menu placement, submenus, touch long-press and the
clipboard permission prompt.
