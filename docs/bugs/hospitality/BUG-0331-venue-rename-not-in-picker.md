# BUG-0331: Renaming a venue in Settings left the venue picker on the old name

- Area: Hospitality, venue settings and the app bar's venue picker
- Status: Fixed
- Reported: 2026-12-07, by the owner
- Where: `dashboard/apps/hospitality/src/screens/venue-picker.tsx`, `dashboard/apps/hospitality/src/screens/venue-events.ts`

## What happened

A manager renamed the venue in Hospitality's Settings and saved. The settings
page showed the new name, but the venue selector in the app bar kept the old
one, in the bar and in its list, until the page was reloaded - and a new tab
still opened on the old name.

## Cause

The picker asks the server which venue the screen is on only when the address
changes, and keeps that answer for the tab and the browser so the bar is drawn
before the server answers. Its list of venues is a cached first page as well.
Saving the venue changed none of those: nothing told the picker the name had
moved, so all three copies stayed on the old name.

## Fix

A save in Settings announces the venue's id and new name to this tab (a window
event) and the browser's other tabs (a BroadcastChannel). The picker replaces
the name it shows only when it is showing that venue, rewrites its kept copy,
and drops its cached list so the next open reads the new names. Covered in
`dashboard/apps/web/test/hospitality/screens/venue-picker.test.tsx` ("after the
venue is renamed in Settings"), which fails without the fix.

## Not covered

Another device that already has the screen open still shows the old name in its
bar until it opens another screen or reloads; its menu and screens refresh
through the live channel as before.
