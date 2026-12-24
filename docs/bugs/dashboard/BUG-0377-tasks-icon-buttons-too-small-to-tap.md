# BUG-0377: Tasks' icon buttons were too small to tap, and its space tabs cut off on a phone

- Area: Tasks
- Status: Fixed, watching
- Reported: 2026-12-11
- Where: `dashboard/apps/web/src/app/globals.css`,
  `dashboard/apps/web/src/app/(app)/tasks/space-view.tsx`,
  `dashboard/apps/web/src/app/(app)/tasks/space-tree.tsx`,
  `dashboard/apps/web/src/app/(app)/tasks/list-view.tsx`,
  `dashboard/apps/web/src/app/(app)/tasks/pickers.tsx`,
  `dashboard/apps/web/src/app/(app)/tasks/planning-view.tsx`,
  `dashboard/apps/web/src/app/(app)/tasks/views/board.tsx`,
  `dashboard/apps/web/src/app/(app)/tasks/views/calendar.tsx`,
  `dashboard/apps/web/src/app/(app)/tasks/views/rows.tsx`

## What happened

On a phone, Tasks drew its icon buttons (delete, edit, add, collapse, the
reply/resolve links in a comment thread) at 20-28 px, the size a mouse hits
and a thumb misses. A space's Overview/Board/List/.../Settings tabs ran past
the screen width with no way to scroll to the ones cut off, and the row they
sit in clipped the active tab's underline. The board's "add a column" editor
and the goal name field were also fixed widths wider than a phone screen.

## Cause

The small controls were sized for a mouse (`p-0.5`/`p-1`/`size-5`/`size-6`/
`size-7`), with nothing widening the area a touch screen answers a tap on.
The space tabs used `flex flex-wrap gap-1 border-b border-border` with
`-mb-px border-b-2` on each tab: wrapping instead of scrolling, and the
wrapper's own bottom border sat over the active tab's `-mb-px` underline,
clipping it.

## Fix

- A new `.tap-target` utility (`globals.css`, `@media (pointer: coarse)`
  only) widens the area that answers a tap to at least 44px, centered on the
  control, without resizing or moving it; a `.tap-target` that follows
  another one in the same row anchors its hit area to its own left edge
  instead of centering it, so two adjacent targets split the gap between
  them instead of overlapping. Applied to every small button across
  Tasks: `automations-panel.tsx`, `docs-view.tsx`, `filter-bar.tsx`,
  `form-editor-dialog.tsx`, `list-view.tsx`, `pickers.tsx`,
  `planning-view.tsx`, `selection-bar.tsx`, `space-tree.tsx`,
  `space-view.tsx`, `task-conversation.tsx`, `task-files.tsx`,
  `task-panel.tsx`, `task-reminders.tsx`, `views/board.tsx`,
  `views/calendar.tsx`, `views/rows.tsx`.
- An `.overflow-y-auto`/`.overflow-x-auto` box that holds a `.tap-target`
  locks its other scroll axis on a coarse pointer, so a widened hit area
  cannot scroll the box sideways (or vertically) on its own.
- The space screen's tab row scrolls horizontally instead of wrapping
  (`overflow-x-auto`, tabs `shrink-0 whitespace-nowrap`) and draws its
  underline as an inset `box-shadow` instead of a border, so a tab's own
  `border-b-2` is never clipped by the row's border; coarse pointers get
  taller tab padding (`py-2.5`).
- The board's new-column editor is `w-[85vw]` below the `sm` breakpoint
  (`w-72` at and above it); the goal name field is `w-full` below `sm`
  (`w-64` at and above it).

## Regression tests

`dashboard/apps/web/test/design/tasks-tap-targets.test.ts`: every small
button under `tasks/` carries `tap-target`; the CSS defines the hit area
only under `pointer: coarse`; a later sibling's hit area stays off the
control before it; a box with a `tap-target` inside locks its other scroll
axis.
