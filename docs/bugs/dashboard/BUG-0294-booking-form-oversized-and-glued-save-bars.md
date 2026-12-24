# BUG-0294: the booking page form was a size larger than the rest of Polaris, and save bars were strips glued to the window's edge

- **Area:** Calendar; Design system
- **Status:** Fixed, watching
- **Reported:** 2026-12-04, by the owner on Calendar -> Booking pages -> New booking page
- **Fixed in:** this change

## What happened

On the new booking page form, the Calendars section (the list of calendars
under "Also check for conflicts in") and the Hours section (the Monday to
Sunday rows, "Closed") read visibly larger than the fields beside them and
than every other Polaris form. The Discard / Create page bar at the bottom was
a full-width strip stuck to the bottom of the window, and the same kind of bar
was drawn a different way on each screen that had one (Game servers among
them).

## Why

The interface sets at 13px (`dashboard/docs/design.md`, "Type"), but nothing
sets that on the page: the document stays at the browser's 16px and each
control carries its own 13px. The booking editor's lines that set no size of
their own - the calendar names, the weekday labels, "Closed", the switch
labels, the empty states - inherited 16px. The booking page list had the
same defect on each page's title.

The save bars had no shared component, so each screen wrote its own:
full-width strips with a top border on some, floating cards with three
different radii, borders and shadows on others.

## Fix

- The booking editor and the booking page list set the scale's 13px
  (`settingType.body`) on their root, so every line that does not choose a
  size gets the interface's.
- `FloatingSaveBar` in `@polaris/ui` is the one save bar: sticky, a step clear
  of the bottom edge and the safe area, `elevated` with its border and
  `shadow-popover`, rounded like a card. Sticky keeps its own space at the end
  of the form, so scrolled to the bottom it sits under the last field instead
  of over it. The status line wraps above the buttons when the width runs out.
- Migrated: calendar booking page editor; game servers challenges, events,
  mods and ranks; hospitality venue settings; account assistant connection
  form; network filter save bar; router; deploy variables editor.
- Not migrated, on purpose: the price editors' footer in hospitality
  (`pricing-panel.tsx`) is the footer of a dialog's scrolling body, not a page
  bar; the self-order basket button is a customer call to action, not a save.
- The host API moves to 1.13 and the calendar declares it, since an app that
  uses the new component cannot run on a dashboard without it.

## Verified

Type check of the dashboard and the calendar app, and the related tests. The
screens were not looked at in a browser.

## Still open

Nothing, once the owner sees the booking form at the interface's size and the
floating bar on the migrated screens.
