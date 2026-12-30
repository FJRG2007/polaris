# BUG-0509: A sign-in waiting for approval did not reach the other device

- Area: accounts-and-security
- Status: Fixed
- Reported: 2026-12-30
- Where: dashboard/apps/web/src/lib/device-approval.ts, dashboard/apps/web/src/lib/key-step-approval.ts

## Seen

On the passkey step of the iPhone app, "approve from a session already signed in"
showed a code and nothing else. No notification reached the signed-in device; the
approver had to find Account > Scan a code by themselves.

## Cause

Three separate gaps.

- The button that sends the request was hidden for accounts with advanced
  protection (and for a held new device), although the gate accepts an approved
  session since BUG-0508. Only the code was left.
- The request's notification never asked for Web Push, so it reached the bell
  and email only.
- The notice is a condition: while an earlier unanswered one was open, a new
  request rewrote it and went to no other channel.

## Fix

The offer follows the same rule as the gate (only a Maximum security profile is
left out), the button reads "Send to my signed-in devices", and every request
pushes to the account's subscribed devices. The approval itself is unchanged:
number matching, PIN, a key-signed-in approver, bound to this session, single
use, two minutes, audited.

## Guard

`apps/web/test/auth/security-key/key-step-approval.test.ts` and
`apps/web/test/auth/device-approval.test.ts`.

## Lesson

Loosening a gate means loosening the screen that offers the way through it.
