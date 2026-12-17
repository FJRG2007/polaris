# BUG-0346: Hospitality's screen tip sat beside the Device button like a step still to do

- Area: Hospitality
- Status: Fixed
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/hospitality/src/screens/view-menu.tsx`, `dashboard/apps/hospitality/src/screens/view-prefs.ts`

## What happened

Every Hospitality screen showed a line of text beside the Device button (the
one that manages layout and touch) all the time, which read as an action
still pending.

## Cause

`ViewMenu` and `PhoneHint` rendered the screen's tip whenever the screen passed
one, with no way to hide it.

## What was changed

- The tip has a hide button. Hiding it is remembered on the device
  (`hospitality:hints`, shown by default) and applies to every screen.
- "Screen tips" in the Device menu and in the venue settings turns them back on.
- The Device button and its menu are unchanged.

## Verified

- The Hospitality type check passes, and the new Spanish strings fit the
  lengths rule. The dashboard suite could not be run locally; CI runs it.

## Not verified

- Not seen in a browser.
