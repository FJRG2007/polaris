# BUG-0413: A session in use is signed out after everyday changes add up

- Area: Auth; Session risk
- Status: Fixed, watching
- Reported: 2026-12-17 (owner)
- Where: `dashboard/packages/core/src/session-risk.ts` (`lifetimeRiskLevel`,
  `ceilingFromUseSignals`), `dashboard/apps/web/src/lib/session-risk/engine.ts`
  (`decide`, `signInCeiling`), `dashboard/apps/web/src/lib/session-guard.ts`
  (step 1)

## Seen

A browser in constant use was signed out less than two days after signing in,
with no limit set on the account. The activity list said nothing about it.

## Cause

The signals noticed while a session is in use - a new address, a browser
update, a missing rotating cookie, two addresses in turn - stay on the session
once seen and add up. None of them ends a session by itself, but from a score
of 60 the level became "high", and the level also set the session's length: one
day from that moment. An ordinary change of address or browser version was
enough to reach it, and the session ended a day later as "expired". That ending
was the only one that left no entry in the activity.

The session's own record goes with it, so the exact signals it held could not
be read afterwards. Another session in the same browser held four of them, at a
score of 55.

## Changed

- Only what was known at the sign-in sets a session's length: a new or flagged
  device, a jump between countries, a private window, and the account's and
  profile's limits. Signals noticed in use still raise the level and ask for
  the second step sooner.
- A session whose length those signals had already cut gets its own length back
  on its next request, even when the shortened one had already passed. A length
  set for new devices in the session limits still applies to it.
- A session that reaches its limit leaves an entry in the activity, with the
  limit and the signals it held.

## Verified

- Vitest: `apps/web/test/auth/session-risk/judge-and-proof.test.ts`,
  `apps/web/test/auth/session-limits/session-limit-flows.test.ts` (through the
  session guard) and `packages/core/test/session-risk.test.ts`.
