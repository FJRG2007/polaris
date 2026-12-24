# BUG-0445: Leaving "Using Polaris as" in one tab left the other tabs still showing it

- Area: Accounts, View as
- Status: Fixed, watching
- Reported: 2026-12-24
- Where: `dashboard/apps/web/src/components/view-as-sync.tsx`, `dashboard/apps/web/src/lib/view-key.ts`,
  `dashboard/apps/web/src/app/(app)/view-as-actions.ts`, `dashboard/apps/web/src/components/app-chrome.tsx`

## What happened

An administrator viewing Polaris as another account pressed "Back to my
account" in one tab. Another tab of the same browser kept the banner "Using
Polaris as <name> - you are <administrator>" and that account's screens.

## Cause (confirmed in code)

A view lives on the session (`view-as-service.ts`), and every tab of a browser
shares the session cookie. Starting or ending a view redraws only the tab where
it happened (`revalidatePath` plus that tab's own navigation). The other tabs
stayed drawn for the old identity while every request they sent was already
answered as the new one: the banner was wrong, and a form typed there would
have been saved to the other account. Starting a view had the same gap in
reverse.

## Fix

- Each page announces the identity it was drawn for (`viewKeyOf`: shown
  account, kind of view, when that view started) on a `BroadcastChannel`
  (`polaris.view-as`) when it mounts.
- A tab that hears a different identity, or comes back into view, asks the
  server which identity the session is acting as (`currentViewKeyAction`, read
  as a background caller so it never counts as activity) and reloads only when
  that is not its own. The message is only a hint, so two tabs cannot reload
  each other in turn.
- Mounted once in the app chrome, so every screen has it.

## Verified

- `test/components/view-as-sync.test.tsx`: the key tells a view from the account
  and one view from the next; a tab announces itself; a tab still on the view
  reloads after another left it; the tab already right stays; no reload when the
  session cannot be read; malformed or same-identity messages are ignored; a tab
  coming back into view checks again.

## Not verified

- Not exercised in a real browser with two tabs.

## If it happens again

- Whether the tabs are in the same browser profile (a private window or another
  browser has its own session and is not affected).
- Whether the stale tab was a Polaris desktop window: note which window and
  build, since the channel only reaches pages of the same origin and profile.
