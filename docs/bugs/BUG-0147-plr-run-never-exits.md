# BUG-0147: `plr run` printed its result and then never exited

- Area: CLI
- Status: Fixed, watching
- Reported: 2026-11-30 (Polar Code end-to-end run 46432006106: `plr run --output-format stream-json` killed after eight minutes, exit code null, nothing on stderr)

## Seen

`plr run "<prompt>"` started the session, the agent answered within seconds,
and `plr` printed the whole stream, result line included - then sat there.
A CI step or script waiting on it never moved on. Nothing went to stderr,
because as far as `plr` was concerned the run had succeeded.

## Cause

The session's events route keeps a stream open for up to 15 minutes while the
session lives, and a session is idle, not over, after a turn. `plr run` stops
reading at the turn's end, which returned out of `readSse`
(`dashboard/packages/sdk/src/sse.ts`); its `finally` only released the
reader's lock. The response body was never cancelled, so its connection stayed
open and kept Node's event loop alive until the server closed it. The run's
records show the turn ending four seconds after the prompt (`turn.end` at
14:38:55.985) and the session idle three seconds later.

## Changed

- `dashboard/packages/sdk/src/sse.ts`: a reader that leaves before the body
  ends cancels it, which closes the connection. Applies to every SDK reader of
  a session's stream (`sessions.events`, `query()`), not only `plr run`.
- `dashboard/packages/cli/package.json`: 0.9.1, the version that carries it.

## Verified

- `dashboard/packages/sdk/test/client.test.ts`, "cancels a body still open
  when the reader leaves early", and `dashboard/packages/cli/test/commands/run.test.ts`,
  "lets go of the stream at the end of the turn": both fail against the
  previous `readSse` and pass with it.
- Process level: the built `plr` against a local server that streams one turn
  and keeps the connection open, as the route does. Before: killed at the 20 s
  cap with the result already printed. After: exit 0 in about a second.
- `.github/workflows/polar-code-e2e.yml`, "runs headless with plr run
  --output-format stream-json", is the end-to-end check.

## If it happens again

The stdout of the `plr` process (the failing e2e assertion now prints its
tail) and whether the last line is a `result`: a result means `plr` is held
open after finishing; no result means the turn's end never reached it.
