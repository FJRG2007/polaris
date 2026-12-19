# BUG-0100: A session moved to the local address reads "Sign-in not recorded"

- Area: Account (sessions, instance handoff)
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

Account > Sessions & devices listed a Polaris Desktop session on the local
address (`lan-*.plr.*`, LAN IP) with "Sign-in not recorded", opened at a time
nobody was using that computer. A session with no record of how it got in is
exactly what that screen exists to flag, so it read as somebody else's.

## Cause

When the usual address stops answering, a signed-in tab or the desktop window
moves to the instance's local address and trades a handoff ticket for a session
there (`dashboard/apps/web/src/app/api/instance/handoff/redeem/route.ts`). That
session is issued through the sealed connected-account sign-in with the provider
`instance-handoff`, which is not in the provider catalog, so the sign-in hook
(`recordSignInMethod` in `packages/auth/src/auth.ts`) noted nothing and the
session's row collected no method, no factor and no origin. The audit entry was
`account.signin` with `method: null`.

On the reported install the evidence matched a move, not a stranger: the
handoff nonce was consumed 77 ms before the session was created, the new
session carried the same desktop device key and computer name as the Polaris
Desktop session signed in on that machine an hour earlier (by QR code, approved
from the owner's phone), and both sessions stayed in use afterwards.

## Changed

- New own sign-in method `address-handoff` ("Moved from another address") in
  `packages/core/src/sign-in-methods.ts`.
- `noteMovedSignIn` (`packages/auth/src/sign-in-record.ts`) records the move in
  one step after the session exists: the method, the second factor the session
  it came from answered, and that session as the authorizer. A failed move
  leaves no note behind.
- The redeem route describes the session that asked for the ticket (device and
  computer name) and records the move; a failure to record never fails the move.
- The sessions list says "Moved from <device>" beside it, linking to that
  session's activity.

## Verify

`packages/auth/test/sign-in/record.test.ts` ("a session moved from another
address") and `dashboard/apps/web/test/instance/handoff-routes.test.ts` (the
three BUG-0100 cases).
