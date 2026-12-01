# BUG-0173: Stuck game passes piled up every thirty minutes and the dashboard went unreachable

- Area: Scheduled work; Game servers; host daemon client
- Status: Fixed, watching
- Reported: 2026-11-30 (lirio-0: dashboard unreachable 23:21-23:25 UTC, recovered on its own)

## Seen

At 23:21:52 the web log said, seven times at once, "the game-firewall |
game-schedules | game-inventories | game-events | game-challenges |
game-seasons | game-mod-announcements pass has been running for 30m; starting
another". Straight after: load average 149, IO pressure full ~50%, swap 7.9/8 GB
with 15 GB RAM free, many `docker exec` into a Minecraft server and Postgres. It
recovered within about three minutes.

The same seven lines were in the log at 22:21:52 and 22:51:52. The web container
had started at 21:50:36, so those passes never finished once after boot: every
thirty minutes a new copy of each was started beside the stuck one, and got stuck
the same way. In the ten minutes before the probe there was not one `rcon-cli`
exec into any game server - the passes were waiting, not working.

## Cause

Every command Polaris sends a Java server waits its turn (`inRconTurn`, one
exchange at a time per server), and that turn had no bound. Inside it, opening
the server's kept console session went through `execCreate`/`execStart` on the
host daemon, neither of which could fail on its own: `call()` had no timeout and
did not settle when a response was cut off, and `execStart` did not settle when
the daemon hung up before answering. One attach that never came back held that
server's turn for the life of the process, and every pass that sent that server
anything queued behind it.

The scheduler's watchdog then made it worse: after thirty minutes it started
another copy of each pass without stopping the first, and all seven were due on
the same tick, so their work reached the host together.

## Changed

- `lib/cron/scheduler.ts`: every pass gets an `AbortController` and a hard time
  (the job's `timeoutMs`, else its lease, else ten minutes, never over thirty).
  On overrun it is aborted and logged with the job, how long it ran and the step
  it was on. A job is never run twice at once (Kubernetes `concurrencyPolicy:
  Forbid`): not while a pass is waiting or running, and not while an aborted one
  is still winding down (for up to thirty minutes, so one wedged promise cannot
  retire the job). Starts are spread by a random part of
  `min(20 s, tick / 2, cadence / 4)` (systemd `RandomizedDelaySec`), without
  costing the job its cadence. Jobs marked `heavy` - the ones that reach into
  containers - run at most three at once across every job
  (`POLARIS_CRON_HEAVY_CONCURRENCY`).
- `lib/cron/job-context.ts`: the pass's signal and step are held for the life of
  the pass, and `ports-hostd.ts` hands that signal to every exec and attach, so an
  aborted pass closes its connections to the daemon.
- `packages/hostd-client`: `call()` settles on a cut-off response, takes a signal
  and gives up after thirty minutes of silence; `execCreate`/`execStart` take a
  signal and give up after thirty seconds; `execStart` fails when the daemon hangs
  up before answering.
- Game servers: `keyedTurns` holds no key past its bound (five minutes by
  default, two for the console turn and the log reader); a console session that
  does not attach in ten seconds fails (and the command goes the one-shot way);
  the read-only passes give each server two minutes (an owner's whole fleet five) and move on; every
  pass names its step and stops between servers once aborted.

## Verified

- Read-only on lirio-0: the timestamps and exec counts above.
- Tests: `test/cron/scheduler-guards.test.ts` (timeout aborts and logs the step,
  no second copy while an aborted one runs, the hold, heavy ceiling),
  `test/cron/scheduler-spread.test.ts` (spread bounds, cadence kept),
  `test/apps/game-jobs-hung-server.test.ts` (one hung owner does not hold the
  pass, turns are released, an unattached session fails),
  `test/deploy/hostd-client-hangs.test.ts` (no daemon call waits forever).

## Not verified

- On a running deployment: which server's attach hung was not established, and
  the daemon side (`crates/polaris-hostd`, `exec/run` and `exec/start`) still has
  no time limit of its own. A command whose connection the dashboard closes ends
  only when the daemon next writes to it.
- An SSH-reached machine's `runIn` does not take the pass signal yet; the
  per-server bounds still apply to it.

## If it happens again

`docker logs polaris-web-<n> | grep "pass was aborted"` names the job and the
step. "the aborted X pass ended" says the abort reached it; its absence says some
call in that step still ignores it.
