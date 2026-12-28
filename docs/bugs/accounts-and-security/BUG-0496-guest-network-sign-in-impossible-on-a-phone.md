# BUG-0496: Nobody could sign in to a guest network from a phone's sign-in sheet

- Area: Router, guest portal; sign-in
- Status: Fixed, not verified on a device
- Reported: 2026-12-27 (owner)
- Where: `dashboard/apps/web/src/app/api/router/portal/account/route.ts`,
  `lib/router/portal/{device-request,identify,pages}.ts`,
  `lib/session-guard.ts`, `lib/device-approval.ts`

## Seen

On an iPhone, in the sheet iOS opens for a Wi-Fi that asks to sign in: the
passkey failed; leaving the sheet to read a two-factor code closed it; the
passkey step after the password offered only a QR and a code; no key ever
answered. Two "Your account was signed in to" notices arrived although the
sign-in never finished.

## Cause

1. The portal sent the sheet to the dashboard's own sign-in. A captive sheet is
   an embedded web view: no WebAuthn, and it closes when the app is left.
2. An account that must use a passkey was then held on `/oauth/security-key`,
   which that sheet can never pass.
3. `session-guard.ts` announced the session on its first request, before the
   passkey demand (and any step-up) was checked, and listed it on Account >
   Sessions.

## Changed

- The portal no longer signs the browser in at all. It proves an account for one
  network grant: a QR and code answered on a signed-in device (the router is
  told then, so the sheet may be closed), or password plus an authenticator
  code or a number picked on a signed-in device. No passkeys, no cookie.
- A session that still owes a factor is marked (`signInIncomplete`), not listed,
  and announced once it is through.
- The dashboard's second factor and passkey step can ask a signed-in browser,
  with number matching.

## Not verified

No phone, router or database was available. Unverified: the sheet's behavior on
iOS and Android, `/ip/hotspot/active/login` against a real RouterOS, and the
migration against PostgreSQL. Where the router command fails, the device is let
in the next time it opens the portal.

## If it happens again

Collect the phone and OS, which screen of the sheet it stopped on, and the
dashboard's `polaris: the router could not log an approved guest in` line.

## Sources

RFC 8628 (device authorization grant); Microsoft Entra number matching
(learn.microsoft.com/entra/identity/authentication/how-to-mfa-number-match);
MikroTik HotSpot manual login (wiki.mikrotik.com/Manual:Hotspot_manual_login);
FIDO dev list on passkeys in the iOS captive sheet
(groups.google.com/a/fidoalliance.org/g/fido-dev/c/rdQq6hBsVfY).
