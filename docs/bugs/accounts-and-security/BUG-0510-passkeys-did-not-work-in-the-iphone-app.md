# BUG-0510: Passkeys did not work in the iPhone app

- Area: accounts-and-security
- Status: Fixed, not verified on a device
- Reported: 2026-12-30
- Where: mobile/ios/Polaris/AppPasskey.swift, dashboard/apps/web/src/app/oauth/app-passkey

## Seen

In the iPhone app, sideloaded with a free Apple ID, the passkey button failed.

## Cause

A web view runs WebAuthn only for a domain in the app's signed `webcredentials:`
entitlement. A self-hosted address is never in it, and a free Apple ID cannot sign
that entitlement at all.

## Fix

The app answers the page's `navigator.credentials` calls itself: the system
passkey sheet when its signature carries associated domains, otherwise the
instance's `/oauth/app-passkey` in the system sign-in sheet, which runs the same
ceremony and hands only the authenticator's answer back. The web view posts it to
Polaris with its own challenge cookie, so no new way to mint a session exists.
The same approach serves adding a passkey and confirming with one.

Precedent: Bitwarden's iOS app answers a self-hosted server's WebAuthn second
factor the same way, on a page the server serves for it
(`bitwarden/clients`, `apps/web/src/connectors/webauthn-mobile.html`, and
`bitwarden/ios`, `TwoFactorAuthProcessor.swift`).

Extensions are not carried (no PRF), so unlocking the vault or a chat key with a
passkey is still unavailable inside the app.

## Guard

`apps/web/test/mobile/app-passkey.test.ts`. The Swift side has no test.
