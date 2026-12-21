# BUG-0436: A phone was signed out as "stolen" after moving between networks

- Area: Auth; Session risk
- Status: Fixed, watching
- Reported: 2026-12-21 (owner, iPhone, Safari)
- Where: `dashboard/packages/core/src/session-risk.ts` (`rotorVerdict`),
  `dashboard/apps/web/src/lib/session-risk/engine.ts` (`judgeSessionRisk`),
  `dashboard/apps/web/src/lib/session-guard.ts` (step 2a)

## Seen

The owner's own session on their iPhone ended at 14:11 with no action of
theirs. The audit log recorded `account.session.compromised` with
`breach: "token-reuse"`, `presented: 32`, `newest: 33`, the same browser
before and after (Safari on iOS), and an address on mobile data. Signing back
in worked, but the device was then flagged, so the new session started at an
elevated risk level with a shorter ceiling.

## Why

Every session carries a rotating token (the "rotor") that moves to a new
generation about every 10 minutes. Presenting a generation older than the
newest one already presented was treated as proof of a second copy of the
cookie, and ended the session. The generation just before the newest was
forgiven only for two minutes after a rotation.

A phone that moves between Wi-Fi and mobile data breaks that assumption: a
request that left just before a rotation can stall on a dead connection and
be retried minutes later with the headers it was built with, carrying the
previous generation. That is the owner's own browser, not a copy, and the
grace window cannot be sized to cover it.

A false positive here is not acceptable: it signs the owner out, flags their
device, and trains them to distrust the alert. A false negative (a real copy
served) is not acceptable either.

## Fix

- The generation exactly one behind the newest, after the grace, is now
  `"stale"`: that one request is refused and logged, and the session is not
  ended. The browser holding the newest generation is untouched.
- A copy holding the previous generation still gets nothing: every request it
  makes is refused, and it cannot obtain a newer generation, because the
  proof call that hands one out runs through the same guard and is refused
  too. No false negative is introduced.
- A generation two or more behind the newest still ends the session, as
  before: no stalled request lives across two rotations.
- Tests: `packages/core/test/session-risk.test.ts` (verdicts inside and after
  the grace), `apps/web/test/auth/session-risk/judge-and-proof.test.ts`
  (the 32/33 case from this report refuses without revoking),
  `apps/web/test/auth/session-risk/rotor-across-navigations.test.ts`.

## How to keep it from coming back

- A hard signal (one that ends a session) must be impossible for the owner's
  own device to produce under normal use: network changes, sleep, stalled or
  retried requests, several tabs, a browser restored from the background.
  Before a signal is made hard, list those cases and test each one.
- Anything that can be the owner's own device is soft: refuse the single
  request, or raise the score, never revoke.
- Related: BUG-0387 (second step on every page), BUG-0402 (own address banned
  as a stolen session), BUG-0413 (everyday changes adding up to a sign-out).
