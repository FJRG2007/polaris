# BUG-0529: Approving from another device sent nothing to the other devices

- Area: Sign-in
- Status: Fixed, not verified on a device
- Reported: 2026-12-31
- Where: dashboard/apps/web/src/lib/device-code-notify.ts, dashboard/apps/web/src/app/oauth/login/send-to-devices.tsx

## Seen

The iPhone app showed a QR and a code to approve from another device, and nothing
arrived on the signed-in devices. The approval screen had to be found by hand.

## Cause

A sign-in code is opened without saying who it is for (its row has no account
until somebody answers it), so there was nobody to notify.

## Fix

"Send it to my devices" under the code. The security-key step already knows the
account; any other screen asks for its email. The account's devices get an in-app
notice and a push, and the Android app a notification, each opening the code's own
approval screen with the device, place and time. Approving needs what it needed
before, plus picking the two-digit number the asking screen shows; a wrong pick
refuses the sign-in. The answer on the asking screen is the same whether or not
the email has an account.

The iPhone app draws no notification for this: it has no Web Push and reads only
calls from the notices stream.

## Guard

`apps/web/test/auth/send-code-to-devices.test.ts` and
`apps/web/test/auth/send-to-devices.test.tsx`.
