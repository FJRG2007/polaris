# BUG-0392: Linking a Google account from Calendar traps Polaris desktop on Google's sign-in

- Area: Calendar; Desktop
- Status: Open
- Reported: 2026-12-14 (owner, reported before)
- Where: not yet located

## Seen

In Polaris desktop, Calendar > link a new Google account opens Google's sign-in
inside the Polaris window. That window has none of the person's Google accounts
signed in. There is no way back to Polaris from that page: the only way out is
to quit Polaris desktop and open it again.

## Cause

Not confirmed yet. The OAuth start link is followed in the app's own window
instead of the system browser, which holds the person's Google sessions.

## To do

Open the sign-in in the system browser from the desktop app and bring the result
back (as the sign-in hand-off already does), or at least give the page a way
back. Desktop releases are not part of this fix.
