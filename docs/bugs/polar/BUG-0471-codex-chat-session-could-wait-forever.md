# BUG-0471: A Codex session in Chat could wait forever, and Stop did nothing while it started

- Area: Polar (Code)
- Status: Fixed, not verified against a real Codex
- Reported: 2026-12-25 (code audit)
- Where: `dashboard/apps/web/src/lib/agents/codex/session-driver.ts`,
  `dashboard/apps/web/src/lib/agents/codex/rpc.ts`

## Seen

Found by reading the code, not reported from a screen:

- No request to `codex app-server` had a time limit.
- Stop did nothing until Codex had named the turn.
- Two sends at once could start two turns.
- Any failure to reopen a thread started a new one and lost the conversation.
- A failed turn gave no reason.
- A ChatGPT plan whose accounts could not be read was left out of Code's
  composer with nothing said.

## Fix

- Every request has a deadline; a connection that misses one is dropped.
- A turn is claimed before anything is awaited, and Stop ends it at any stage.
- A new thread is started only when Codex says it holds no such thread. Other
  failures are retried, then shown.
- A failure says which kind it is, in Polaris's words.
- The composer lists an unreadable plan as a problem.
- Tests: `test/agents/codex/session-driver.test.ts`,
  `test/polar/agents/composer-problems.test.ts`.

## Not verified

A real Codex. Stop while the session's machine is still booting is outside the
driver and unchanged.
