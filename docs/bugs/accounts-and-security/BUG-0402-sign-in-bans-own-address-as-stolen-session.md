# BUG-0402: Signing in, switching accounts or opening another account ended the session as stolen and banned the operator's own address

- Area: Accounts, Firewall
- Status: Fixed, watching
- Reported: 2026-12-15 (owner)
- Where: `dashboard/apps/web/src/lib/session-risk/cookies.ts` (`readDbscValue`),
  `dashboard/apps/web/src/lib/session-risk/engine.ts`,
  `dashboard/apps/web/src/lib/session-risk/firewall.ts` (`reportStolenAddress`),
  `dashboard/packages/core/src/instance-fallback.ts` (`isGatewayFailure`),
  `dashboard/apps/web/public/sw.js`, `dashboard/apps/web/public/offline.html`,
  `dashboard/services/edge-guard/src/`

## Seen

After switching to a demo account in the browser, every account was signed out
again and again, including after signing in fresh, and Polaris desktop lost
access too. The browser then said "Polaris is not reachable" and sent the
operator to the LAN address (`lan-192-168-x-x.<domain>`), where the passkey
cannot work because it belongs to the public domain. Incognito could still open
the sign-in page.

The audit log showed `account.session.compromised` with `breach: device-key`,
`via: dbsc` six times between 18:13 and 18:24 UTC on 2026-12-15, across three
accounts (the operator, demo, testing), all from the operator's home address,
and a `WafBan` from source `session-risk` on that address after each one. No
other address was affected; the earlier compromised entries (September and
November) are a different check (`client`).

## Cause

Two faults in a row.

1. The stolen-session detection (#1586, 2026-12-13) reads the DBSC cookie
   bound to the session and treated a value that does not answer for this
   session as forged: `readDbscValue` returned `invalid`, and the engine ended
   the session as stolen. But a browser holds one DBSC cookie for every account
   signed in on it. After switching accounts, opening another account
   (Admin > Open their account), or signing in again after a revoked session,
   the request carries the previous session's cookie, which is "invalid" for the
   new one. Each time, `reportStolenAddress` put the address under a one-hour
   browser check, and the operator's own home line was banned. "Invalid" added
   no protection: an attacker who cannot mint the value simply sends none,
   which is the `missing` path.
2. The edge guard answers a browser check with a 503. The service worker, the
   offline page and the desktop's instance fallback took every 503 for a
   gateway in front of a dead Polaris, so they showed "not reachable" and
   offered the LAN address instead of the guard's own page.

## Changed

- `readDbscValue` reads a value that does not answer for this session (or does
  not parse) as `missing`, which unbinds DBSC softly (`deviceKeyLost`) instead
  of ending the session. The `invalid` state is gone, and so is the breach.
- `reportStolenAddress` does not hand an address to the firewall while a live
  session the risk engine does not score high is on it: a household, an office
  or the operator's own line keeps working, and the stolen session itself is
  still ended.
- The edge guard marks its browser check and its block page with
  `x-polaris-guard-answer` (`challenge`, `blocked`). `isGatewayFailure` takes
  that header, and the service worker, the offline page and the instance
  fallback show such a page as it stands instead of falling back. The
  sign-in-unavailable 503 stays unmarked: it means the Polaris behind the edge
  is unreachable, so falling back to another address is still right there.

## Mitigation on the affected instance

Before the fix shipped, two temporary triggers were installed on the
operator's database: `hotfix_no_dbsc` on `SessionRisk` (keeps `dbscId` null, so
DBSC is never bound) and `hotfix_no_session_risk_ban` on `WafBan` (drops any
ban from source `session-risk`). The `session-risk` bans were deleted and the
address removed from the edge snapshot. Both triggers are to be dropped once an
image with this fix is installed.

## Tests

- `dashboard/apps/web/test/auth/session-risk/keys-and-cookies.test.ts`:
  another session's DBSC cookie, a wrong id and garbage read as missing.
- `dashboard/packages/core/test/gateway-failure.test.ts`: a guard-written 503
  is not a gateway failure.
- `dashboard/apps/web/test/app/installable.test.ts`: the service worker shows
  the guard's check and block pages instead of the offline page.
- `dashboard/services/edge-guard/test/block-page.test.ts`: the block page
  carries the header.
