# BUG-0460: A Codex session in Polar stayed on "Starting"

- Area: Polar (Code)
- Status: Fixed, watching
- Reported: 2026-12-25 (owner)
- Where: `dashboard/packages/core/src/agent-clis.ts`,
  `dashboard/apps/web/src/lib/agents/session-commands.ts`

## Seen

Every new Codex session in Polar's Code mode showed "Starting" and never took a
message.

## Why

Two causes, both seen on the owner's server:

- Twelve folders of the account's kept `.codex` home (sessions, sqlite,
  thread-writer-locks and others) belonged to root since 2026-12-20, left by a
  run outside the agent's user. The boot hands the home to the agent only on the
  first session, so Codex, running as the agent, could not start a thread:
  `thread-store internal error: Permission denied (os error 13)`.
- Codex checks for an update on its first screen. The prompt the session types
  landed on that offer: Codex updated itself, printed "Please restart Codex" and
  exited.

## Fix

- Every boot gives back to the agent whatever in the tools' own folders is not
  its own. The npm tree and caches are never walked, so the boot does not slow
  down.
- Codex starts with `-c check_for_update_on_startup=false`, which Codex documents
  for installs whose updates are managed elsewhere. Polaris installs it.
- The owner's folders were handed back on the server by hand on 2026-12-25.
- Test: `test/agents/session-commands.test.ts`.

## Not verified

A Codex session answering on the server after this is deployed.
