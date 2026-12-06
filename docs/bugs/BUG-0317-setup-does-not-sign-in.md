# BUG-0317: Creating the administrator lands on the sign-in screen instead of signing in

- Area: Install, sign-in
- Status: Partly fixed - the refusal is shown now; its cause on the owner's VPS is not known yet
- Reported: 2026-12-06, by the owner after the first setup on a VPS reached by its public address
- Where: `dashboard/apps/web/src/app/oauth/setup/setup-form.tsx`

## What happened

The setup form creates the account and then signs it in with the same
password. It only looked at one kind of refusal - an address sign-in is not
accepted on. Any other refusal (the sign-in check, the rate limit, a server
failure, the password itself) was ignored: the form moved on to `/` with no
session, and the session guard sent the new administrator to the sign-in
screen with nothing on it to say what had happened.

## Fix

- Every refusal is shown on the setup form, after a sentence saying the
  account was created, and logged to the browser console with its code.
- The button becomes "Sign in" and the next submit only signs in, since the
  account already exists and running setup again would be refused.

## Still open

Why signing in was refused on the owner's VPS. The next setup shows the reason
on screen; with it, the cause can be fixed.
