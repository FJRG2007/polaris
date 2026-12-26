# BUG-0475: An account out of credits was picked again by the rotation

- Area: Polar (Code, chat, code review)
- Status: Fixed, watching
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/web/src/lib/agents/account-rotation.ts`,
  `dashboard/apps/web/src/lib/agents/out-of-credits.ts`,
  `dashboard/apps/web/src/lib/agents/codex/session-driver.ts`,
  `dashboard/apps/web/src/lib/polar/router/health.ts`

## Seen

A ChatGPT account answered "Your workspace is out of credits" and was picked
again, with no cooling reason, while accounts at a rate limit were cooling.

## Why

- A Codex session in Chat (app-server) never told the rotation that a turn
  failed.
- "Out of credits" was not a failure the rotation recognized.
- The router never wrote a credit refusal on a plan account.
- Picking an account by priority did not look at its cool-down.
- The rotation's write excluded rows with no cooling reason (SQL `NOT IN` over
  a null). Read from the query, not seen on a database.

## Fix

- Such an account is cooled with reason `spent`, shown as "Out of credits":
  until the reset the provider names, else 1 hour doubling to 24. The first
  answered turn clears it.
- Sessions, the router, code review and account selection pass it over while
  another account is ready.
- Test: `test/agents/account-rotation.test.ts`,
  `test/polar/router/plan-limit.test.ts`.

## Not verified

A real account out of credits on a deployment. If it comes back, collect the
account's cooling reason and the failed turn's text.
