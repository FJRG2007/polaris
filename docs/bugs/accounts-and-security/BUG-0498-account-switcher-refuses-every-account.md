# BUG-0498: The account switcher lists every account but switches to none

- Area: Auth
- Status: Fixed, watching
- Reported: 2026-12-28
- Where: dashboard/apps/web/src/app/device-account-actions.ts

## What was seen

The Switch accounts dialog listed both accounts signed in on the browser, with
neither marked Active. Choosing the other one answered "That account is no
longer signed in on this browser.", and a second try "Something went wrong.
Try again." The account could not be reached from the dialog at all, although
its session was alive.

## Cause

Since #1684 the dialog talks to an API route (`api/account/device-accounts/[op]`)
instead of server actions, so a page opened before an update keeps working. The
route runs the same actions, and the actions read the request's headers with
`headers()` and hand them to better-auth as they came.

API routes are not behind the middleware, and the middleware is what translates
Polaris's cookies to their stems. Over HTTPS the browser sends them as
`__Host-polaris.session_token` and `__Host-polaris.session_token_multi-<token>`
(VULN-0061), while better-auth reads and writes `polaris.session_token`. With the
prefixed names:

- the active session was not found, so no account was marked Active;
- the multi-session list still found every account, because it matches any
  cookie containing `_multi-`;
- `setActiveSession` looks the chosen account up as
  `polaris.session_token_multi-<token>`, found nothing, and refused the switch,
  which the action reports as "no longer signed in".

Sign-out of one account and sign-out of all from the same dialog went through
the same headers and were affected the same way.

## Fix

`requestHeaders()` in `device-account-actions.ts` passes the headers through
`stemmedHeaders()` (`lib/host-cookies`), which leaves already stemmed headers
untouched, so the actions behave the same behind the route and as server
actions behind the middleware.

Rule for the class: any API route that hands a request's cookies to better-auth
reads them through `stemmedHeaders()`. A sweep of the routes built on
`actionRoute` found no other action that reads `headers()` and calls auth.

## Verified

- `test/account/device-account-actions.test.ts`: a switch with prefixed cookies
  hands the auth package the stems only.

## Not verified

- A switch in a browser on the live instance, after the update.

## If it comes back

Look in Activity for an `account.session.switched-to` entry at the time of the
attempt. Its absence means the switch was refused before any session changed.
