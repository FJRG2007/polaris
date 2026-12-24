# BUG-0254: `plr run` reported success with an empty result, before the agent's answer

- Area: CLI
- Status: Fixed, watching
- Reported: 2026-12-02 (Polar Code end-to-end run on PR #1205, job 143380327070: the headless scenario got `"result":"","num_turns":0` while the agent had answered)

## Seen

`plr run --output-format stream-json "<prompt>"` printed the init line and a
`success` result with no text and `num_turns: 0`, then exited 0. The session's
own thread showed the agent's answer.

## Cause

The server records a turn's messages by reading the agent's transcript after
the agent reports the end of the turn (`session-hook-ingest.ts`: `turn.end`,
then `syncSessionHistorySoon`). The message row is written about two seconds
after `turn.end` (artifact of run 46445669032: `turn.end` id `01a22d48-f2a1`,
the answer `01a22d48-fa64`, ~2 s later by their UUIDv7 time), so the stream
delivers `turn.end` first. `plr run` stopped reading on `turn.end` and printed
the result before the answer arrived.

## Changed

- `dashboard/packages/cli/src/commands/run.ts`: a turn that ends with nothing
  said yet keeps reading for up to 10 s (`POLARIS_RUN_SETTLE_MS`), and stops at
  the first answer. The stream is still let go of at the end (BUG-0147), by
  aborting its fetch when a frame was still awaited.
- `dashboard/packages/cli/test/commands/run.test.ts`: "waits for the answer
  when the end of the turn arrives before it" (fails on the previous `run.ts`).

## Verified

- CLI `run.test.ts`: 11/11 locally.
- The Polar Code end-to-end headless scenario: on this PR's next CI run.

## If it happens again

The session's `AgentSessionEvent` and `AgentSessionMessage` rows for the turn
(ids and `createdAt`), and the stream-json output of the run.
