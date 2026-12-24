# BUG-0317: Creating the administrator lands on the sign-in screen instead of signing in

- Area: Install, sign-in
- Status: Fixed, waiting for the owner's check on a new install
- Reported: 2026-12-06, by the owner after the first setup on a VPS reached by its public address
- Where: `dashboard/apps/web/src/app/oauth/setup/setup-form.tsx`, `dashboard/apps/web/src/app/oauth/accept-invite/accept-invite-form.tsx`, `dashboard/apps/web/src/app/oauth/new-account-sign-in.ts`

## What happened

The setup form creates the account and then signs it in with the same
password. It only looked at one kind of refusal - an address sign-in is not
accepted on. Any other refusal (the sign-in check, the rate limit, a server
failure, the password itself) was ignored: the form moved on to `/` with no
session, and the session guard sent the new administrator to the sign-in
screen with nothing on it to say what had happened.

The owner opened the setup link on `https://<public IP>`, landed on an empty
sign-in screen with no message, and then signed in by hand with the same email
and password at the first try. Since the session guard sends a request to the
bare sign-in screen only when it carries no session, either the automatic
sign-in was refused and the refusal ignored, or it worked and the router's
client-side move to `/` reused what it had for `/` from before the session
existed. Accepting an invite had the same two gaps.

## Fix

- `signInNewAccount` (`app/oauth/new-account-sign-in.ts`), used by the setup
  form and the invite form, signs the new account in, turns every refusal into
  its sentence, and reads the session back before the page leaves.
- A refusal is shown on the form after a sentence saying the account was
  created, and logged to the browser console with its code. The button becomes
  "Sign in" and the next submit only signs in, because creating the account a
  second time would be refused.
- Both forms enter the dashboard with a whole page load instead of the
  router's move, so nothing kept from before the session can answer for `/`.

## Not verified

No container runs on the development machine; the first setup on a VPS after
this ships is the check.
