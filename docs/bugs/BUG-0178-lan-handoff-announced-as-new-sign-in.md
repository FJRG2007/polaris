# BUG-0178: The page's own move to the LAN address was announced as a new sign-in

- Area: Account security (sign-in notices), address hand-off
- Status: Fixed (not yet observed on a real move after the fix)
- Reported: 2026-12-01 (owner: "new sign-in - Brave on Windows - 192.168.1.131,
  received 12/01/2026 02:23", with no sign-in made anywhere)

## Seen

A "new sign-in" notification for the owner's own PC and browser. The Traefik
access log shows the dashboard restarting for an update at 01:23:12 UTC and, at
01:23:45, that same PC (192.168.1.131, Brave) calling `/api/auth/get-session` on
the instance's LAN name (`lan-<ip>.<domain>`) instead of the public domain. The
same person on the same browser had been handed over to another origin of the
same Polaris, which has its own cookie, and the session made there was announced.

## Cause

1. The tab carries its session to another address of the instance with a ticket
   (`lib/instance-handoff`, `POST /api/instance/handoff/redeem`, #1233 moves it on
   its own when the domain drops). The redeem issues a fresh session for the new
   origin and notes it as `address-handoff` (`noteMovedSignIn`), so Account >
   Sessions already read "moved from <device>".
2. The session guard's first-request path (`createSessionState` in
   `lib/session-guard.ts`) announced every usable new session with
   `notifySessionOpened`, whatever the sign-in method. A move went through the same
   path as a password sign-in and raised the same notice. With login approvals on,
   it was also held as "waiting for approval", and the second-factor policy could
   ask it for a step its source session had already answered.
3. The ticket was not bound to the device: anyone holding it could redeem it from
   any browser. It was MACed with a key derived from the instance key, bound to
   the asking session (which had to still be alive), to one origin, single-use and
   short-lived, so presence on the LAN alone never gave a session; but a leaked
   ticket worked from another device.

## Changed

- `lib/session-guard.ts`: a new session is a continuation only when three things
  agree - the sign-in note says `address-handoff`, the redeem marked this very
  session (`lib/handoff-continuation.ts`; the note alone is per account, and a
  sign-in from another browser at the same moment could collect it), and the
  session it came from is still this account's, live, approved and owing nothing.
  A continuation is not announced, is not held for approval and owes no extra
  factor. It is still written down as what it is: the session row keeps
  `signInMethod: address-handoff` and the source session as authorizer, and the
  `account.signin` audit entry carries `method: address-handoff, continued: true`.
- `api/instance/handoff/redeem`: the ticket is refused (after it is spent) when
  the browser presenting it is not the one whose session asked for it
  (`sameBrowser` in `lib/instance-handoff.ts`: the client-binding comparison plus
  the system). The session it creates is marked as a continuation.
- `@polaris/auth` `signInWithConnection` also returns the id of the session it
  created, so the redeem can mark that one session.
- `api/instance/handoff`: no tickets while an administrator is viewing as another
  account (they could never be redeemed; now they are not minted).

Any other way in - password, passkey, scanned code, outside account, emailed link,
or a move whose mark, source session or browser does not check out - is announced
exactly as before.

## Verified

- `test/auth/handoff-sign-in-notice.test.ts`: a move is not announced, not held
  for approval, owes no step-up, is recorded as a move; a password, passkey or
  scanned-code sign-in, a session that collected a move's note without the mark,
  and a move whose source session ended are all still announced. Six of its cases
  fail with the guard change reverted.
- `test/lib/instance/handoff-redeem.test.ts`: the same browser gets a session and
  the continuation mark; another browser with the same ticket is refused and the
  ticket is spent; forged, reused and orphaned tickets are refused.
- `test/lib/instance/instance-handoff.test.ts`: `sameBrowser` accepts the same
  browser after a version update and refuses another browser or system.

## Not verified

- A real move on the owner's network after the fix (no Docker here).
- Why the tab moved 33 s after an update restart at all. `awayStep` refuses to move
  while an update is known to be rolling over; this report suggests the tab did not
  know, or the domain was still unreachable through the relay after the dashboard
  was back. That is the BUG-0172 area and is not changed here.

## If it happens again

The `account.signin` audit entry for the announced session (`method`, `continued`),
the session row's `signInMethod` and `authorizedBySessionId`, and whether a
`handoff-session:<sessionId>` counter row was written for it.
