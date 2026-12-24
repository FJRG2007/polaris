# BUG-0300: an account Polaris signed out vanished from the sign-in page without a reason

- **Area:** Account security, sign-in
- **Status:** Fixed
- **Reported:** 2026-12-04, by the owner: on a VPN, the sign-in page's chooser listed
  only two other accounts and nothing said why his own was gone
- **Fixed in:** fix/signout-reason-survives

## What happened

The owner's session was ended by an access rule (a country refused while on a
VPN). The sign-in page showed no notice, and the account had dropped out of the
"signed in on this browser" list.

## Why

`guardSession` revokes the session and answers a redirect with the reason
(`/oauth/login?blocked=1`, `?compromised=1`, `?expired=1`, ...). Only a page load
turns that into an address the browser shows. The same guard runs on streams,
polls and beacons (`backgroundUser`, which answers null), on API routes, on
prefetches and out of band when the rules change (`revokeSessionsRefusedByRules`).
After an address change the very next request re-runs the rules, and with a tab
open that request is usually a poll - so the session was deleted on a response
nobody saw. The next page load found no session and redirected to a plain
`/oauth/login`. The chooser lists only live sessions and the account switcher
clears the cookies of dead ones, so the account vanished silently.

## Fix

- The guard reads the session's token before deleting it and records the reason
  in `EndedSession`, keyed by a hash of the token
  (`dashboard/apps/web/src/lib/ended-sessions.ts`). The browser keeps presenting
  that token in its multi-session cookie, so only that browser can find the row.
  `revokeSessionsRefusedByRules` records its sessions the same way.
- When the switcher clears a dead session's cookie, the hash is carried over to
  an httpOnly `polaris.ended` cookie first.
- The sign-in page lists those accounts with the reason, "Sign in again" (address
  prefilled) and dismiss, until dismissed or signed in again; the general notice
  falls back to the record when the address carries no reason. The public text
  stays at the reason's category.
- The owner's Activity names the rule (`account.signin.blocked` and the other
  session-ending entries now read as a sentence), including sessions ended by a
  rule change, which recorded no entry before.

## Still open

A browser whose only trace of the session was the session cookie itself, and which
had that cookie cleared by a session refresh before reaching the sign-in page,
still sees no reason. Every sign-in also sets the multi-session cookie, so this
needs a session opened before that cookie existed.
