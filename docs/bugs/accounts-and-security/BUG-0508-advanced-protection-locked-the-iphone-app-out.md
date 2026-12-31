# BUG-0508: Advanced protection locked the iPhone app out after the sign-in was approved

- Area: accounts-and-security
- Status: Fixed
- Reported: 2026-12-30
- Where: dashboard/packages/auth/src/security.ts, dashboard/apps/web/src/lib/instance-security.ts

## Seen

The owner signed in to the iPhone app (installed with a free Apple ID) on an account
with advanced protection on. A passkey cannot be answered inside the app, so they used
the other way: the sign-in code, approved from Safari on the same phone, a session that
had itself signed in with a passkey. The approval went through (`account.signin.qr-approved`,
then `account.signin` with method `qr-code`), and the app was sent straight back to the
passkey step. The new session sat at `signInIncomplete` with `keyVouched` true.

## Cause

`advancedProtectionOwesKey` asked `sessionOpenedWithPasskey`, which only counts a passkey
used on that very session. A sign-in approved by a passkey session is recorded as
`keyVouched`, and every other passkey requirement accepts it through
`sessionMeetsKeyRequirement`, but advanced protection had been written to ask for the
key on every device. The iPhone app's web view cannot run WebAuthn for a self-hosted
address (that needs an associated domain a free Apple ID cannot sign), so the approval
was the only way in, and it was refused.

## Fix

Advanced protection, and the per-device "a new device needs a passkey" rule, now accept
a sign-in vouched for by a passkey session of the same account. The approval is still
the same one: shown on the approving device with the device and place, single use and
short lived, recorded in the audit log. A Maximum security profile still asks for the
key itself, and turning advanced protection off still needs a session opened with a
passkey.

## Guard

`packages/auth/test/account/advanced-protection.test.ts`: a code approved on a passkey
device owes nothing; one approved on a device that did not sign in with a passkey still
owes it.

## Lesson

A second way in that is refused by the strictest setting is not a second way in. When
a requirement has an alternative, every gate that asks for it has to read the same
predicate.
