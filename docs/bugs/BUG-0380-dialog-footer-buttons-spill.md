# BUG-0380: The share dialog's Share and Done buttons ran into each other, and other dialog footers spilled the same way

- Area: Dashboard
- Status: Fixed, watching
- Reported: 2026-12-11
- Where: `dashboard/apps/web/src/components/access/share-dialog.tsx`,
  every `flex justify-end gap-*` row of buttons across `dashboard/apps` and
  `dashboard/packages` (202 rows in 146 files),
  `dashboard/apps/web/src/app/(app)/admin/domains/setup-wizard.tsx`,
  `dashboard/apps/web/src/app/(app)/home/customize-dialog.tsx`

## What happened

Sharing a remote desktop (the one share dialog every resource uses), the
footer's buttons were cramped and overlapped instead of laying out with space
between them.

## Cause

The dialog's button rows did not wrap. The staged-invite row (Cancel, Share)
was `flex justify-end gap-2`; the footer's left group (Copy link, History)
was `flex min-w-0 items-center gap-2` beside Done. With the dialog narrow - a
phone, a larger text size, zoom, a longer translation - a row that cannot
wrap keeps every button on one line, and `min-w-0` let the group shrink below
its own buttons, so they spilled past the dialog's edge and under Done.

Rendered headless (Chromium, es-ES labels, the dialog's own surface classes
compiled with the dashboard's Tailwind config) at 260-640 px wide and text
sizes 16/24/32 px: before the fix Cancel and History ran outside the dialog
at 24 px from 260 to 375 px wide, and at 32 px up to 480 px, with Share and
History clipped at 260 px.

## Fix

- The share dialog's rows wrap (`flex-wrap`), and the footer's group no longer
  carries `min-w-0`, so it is never narrower than its widest button and Done
  moves to the next line when they do not fit. The `gap-2` between them stays.
- The same pattern everywhere: every end-aligned row (`justify-end`) whose
  first child is a button now has `flex-wrap` (202 rows, a one-word class
  change each), and the two spread footers that held buttons without it
  (domain setup wizard, home customize dialog). `DialogFooter` already
  wrapped.

After the fix the same render reports nothing outside, clipped or overlapping
from 320 px at 24 px text size upward. Left as is: at 32 px text size on a
260-320 px screen a single button ("Historial" with its icon) is wider than
the whole dialog by itself, which no wrapping can answer.

## Regression tests

`dashboard/apps/web/test/design/action-rows-wrap.test.ts`: fails on any
end-aligned row that opens with a button, or spread footer ruled off with
`border-t` that opens with a button, a button group or a labelled switch,
without `flex-wrap`, in every app and package; and on the share dialog's
footer group losing `flex-wrap` or gaining `min-w-0`. Checked to fail with the
share dialog's old classes put back.
