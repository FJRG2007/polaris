# BUG-0438: The desktop app's move to its LAN address got stuck on the passkey screen

- Area: Auth; Instance security
- Status: Fixed, watching
- Reported: 2026-12-21 (owner, Polaris Desktop on Windows)
- Where: `dashboard/packages/auth/src/security.ts` (`sessionOpenedWithPasskey`),
  `dashboard/apps/web/src/lib/instance-security.ts` (`owesPhishingResistantSignIn`)

## Seen

The owner, signed in to Polaris Desktop with a passkey, was shown "Sign in with
a passkey or security key" and "The key did not answer" with no way through.
To them it looked like being signed out again.

## Why

The desktop app moves its session to the instance's LAN address
(`lan-...` host) through `/api/instance/handoff/redeem`. The new session is
recorded with the sign-in method `address-handoff`, and the passkey requirement
only accepted `passkey`. So the moved session was sent to the passkey screen,
at an address the passkey is not registered for, where the key can never
answer: a dead end for a session that had signed in with a passkey minutes
before.

## Fix

- `sessionOpenedWithPasskey` follows an `address-handoff` session back to the
  session it continues (same account, bounded number of moves) and reads that
  sign-in's method. Every passkey demand (instance requirement, new-device
  rule, advanced protection, Maximum profile) goes through it.
- Only that method is followed. A QR or approval sign-in is another device
  and still has to prove itself; a move from a password sign-in is still
  asked for a passkey.
- Test: `packages/auth/test/passkeys/handoff-keeps-passkey.test.ts`.

## How to keep it from coming back

A gate that asks for proof must never be raised where the proof cannot be
given (a passkey on an address it is not registered for). Any new sign-in
method that continues an existing session must be checked against every gate
the original session already cleared. Related: BUG-0436, BUG-0387.
