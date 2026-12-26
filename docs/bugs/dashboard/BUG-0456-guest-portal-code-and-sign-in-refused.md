# BUG-0456: The guest portal refused every code, and its account sign-in was not Polaris's

- Area: Router (guest portal)
- Status: Fixed, watching
- Reported: 2026-12-25 (owner, on the guest network)
- Where: `dashboard/apps/web/src/lib/router/portal/service.ts`,
  `dashboard/apps/web/src/app/api/router/portal/account/route.ts`,
  `dashboard/apps/web/src/app/api/router/portal/route.ts`,
  `dashboard/apps/web/src/lib/router/portal/pages.ts`

## Seen

- Entering a valid access code: "We could not connect you right now. Try again
  in a moment." Every code, every time.
- "Sign in with Polaris" opened a page of its own with an email and a password,
  with no username, no passkey, no show-password button and none of the other
  ways in; right details answered "Those details did not work".
- Registering with a name and an email answered "Check your name and your email
  or phone", which does not say which one.
- The account option was offered last, below the code and the registration.

## Why

- Redeeming a code ends the remembered account access of the device. It passed
  an empty string as the record to keep, and Postgres refuses `id <> ''` on a
  UUID column (`P2023`). The router login had already been made, so the guest saw
  a router error for a good code. The test database accepted any value, so no
  test saw it.
- The HTTPS account page was a second sign-in written for the portal (email and
  password, then a code), not the dashboard's sign-in. It could only ever offer a
  subset, and it refused passkey-only and protected accounts outright.
- A refused registration answered one sentence for every field.

## Fix

- A code keeps no record (`supersede(..., null)`), so the filter is left out.
- The account page sends a visitor with no session to `/oauth/login` and back
  (`signInHref`), so every way in the dashboard has works here and stays the same
  code. Signed in, it only asks to confirm, so a link made by somebody else does
  not spend the session unseen. The portal's own password, second-step and
  schema code is deleted.
- A refused registration names the field (name or contact); a refusal on neither
  is logged by field name, never by value.
- Order on the guest page: account, code, registration.
- Never letting in who should not be: a registration or account login whose
  record cannot be written is taken back off the router before the error shows;
  the grant stays one-use, bound to the device the router reports.
- The issue form makes one code by default; several at once is a switch.
- Tests: `test/router/portal/service.test.ts` (the table mock now refuses a
  non-UUID id like Postgres), `account-route.test.ts`, `pages.test.ts`,
  `route.test.ts`, `voucher-issue.test.tsx`.

## Not verified

On a real phone on the guest network. Sign-in through an outside provider
(Google, GitHub) needs that provider's hosts in the walled garden, which only the
dashboard's own host is today.

## How to keep it from coming back

Test mocks of the database refuse what Postgres refuses (ids that are not ids).
One sign-in in Polaris: anything that needs an account sends the person to it.
