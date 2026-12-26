# BUG-0480: In Polaris desktop a tooltip opens under the window buttons

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-12-26, by the owner, again: the window's minimize, maximize and close sit on top of something on the page
- Where: `dashboard/packages/ui/src/lib/title-tooltips.ts`, `dashboard/packages/ui/src/lib/window-controls-height.ts`

## What happened

A screenshot shows a rounded box behind the window buttons with only its bottom
edge showing, centered over a share button just under the top bar: that button's
tooltip.

## Cause (confirmed in code; matched to the screenshot, not reproduced)

The tooltip is placed above its element whenever `top >= 8`. In the desktop app
the first 47px are the window buttons, drawn over the page above any z-index, so
a tooltip for anything just under the header opened inside them.

The earlier fixes (BUG-0025) held each kind of surface separately: CSS-pinned
dialogs and full-window layers, then Radix popups. Their tests look for exactly
those. A layer that measures its own position in code matched neither, and the
title tooltip (added 2026-12-11) was one. Others had the same flaw: the call
control hint, the emoji and soundboard pickers, the person card, mail contact
suggestions, the share dialog's account list, the editor's selection toolbar and
`@` `/` `:` lists, and the calendar's "+N more" popover.

## Fix

`windowControlsHeight()` (now in `lib/window-controls-height.ts`) is the top of
the window for everything placed by hand; Floating UI popups outside Radix take
`clearOfWindowControls` or the `belowWindowControls` middleware. It is 0 in a
browser. No desktop client change: the overlay stays 47px.

## Tests

- `packages/ui/test/window-controls-floating.test.ts`: tooltip and list placement
  with the overlay on.
- `apps/web/test/ui/window-controls-floating.test.ts`: a sweep that fails on any
  file that measures an element and the window without the band, or a Floating UI
  popup without the guard.

## Not verified

The real desktop window was not run and nothing was rendered.

## If it happens again

Identify what shows under the buttons. If it is drawn by a component the sweep
does not see (placed from numbers alone, or vendored editor code), route it
through `windowControlsHeight()` and widen the sweep.
