# Server code review runs: slots, resource caps and how one closes

A server run is a whole checkout plus an agent on the machine Polaris itself
runs on - not a session on a client's own host. Every pull request opened or
pushed used to start one at once, so a handful of pushes put five or six of
them on the box together: load went past fifty, the dashboard stopped
answering, and the model's own plan refused the burst as rate limiting.

## The queue is the database

`MAX_SERVER_RUNS` (2, `apps/web/src/lib/agents/server-run-slots.ts`) is how
many server runs may be on the box at once. A run past that ceiling stays
`queued` in its own `AgentRun` row (`startedAt: null`) - the database is the
queue, so a restart loses nothing - and starts when one ends.

- **Claiming happens under `pg_advisory_xact_lock('polaris.agents.server-run-slots')`**
  inside a transaction (`claimWaiting`), so two passes racing anywhere cannot
  both fill the same slot. A claim sets `startedAt`; a run whose owner is
  paused, or whose repository is disabled, is skipped and keeps its place in
  line without holding up anybody else's. `startableRuns` (`run-startable.ts`)
  puts that in the query, here and for the runs held by a plan limit
  (`limit-hold.ts`), so runs that cannot start never fill a batch. One somebody
  pressed Try now on (`holdForced`) starts through the pause.
- **A start that fails closes the run with its reason** (`startClaimed`) and,
  for a run somebody started by hand, that reason comes back to them if it
  resolves within `START_ANSWER_MS` (5 s, `agent-dispatch.ts`) - otherwise the
  run is just queued or starting, same as an automatic one.
- **A restart that interrupts a claim is recovered, not stuck.** A claimed run
  with no container recorded after `LOST_CLAIM_MS` is asked about through
  `serverRunState`: if the engine now has a container, the run is marked
  `running`; if not, it is requeued (`recoverLostClaims`).
- **`startWaitingServerRuns` runs one pass at a time in this process** - a call
  made while a pass is already going runs again after it, and a slow container
  start happens outside the pass, so it holds up neither the next pass nor
  whoever asked for this one.
- **Ending a run frees its slot right there.** `finishAgentRun`
  (`agent-run-service.ts`) starts another pass the moment it closes one or puts
  one a plan limit refused back to waiting, and
  the periodic sweep (`closeDeadServerRuns` + `startWaitingServerRuns` in
  `lib/cron/jobs.ts`) catches anything that ends with nobody listening.
- **Canceling a server run** (`cancelServerRun`) stops its container, finishes
  it as `cancelled`, then stops the container once more - one that came up
  between the two was started while the run still read as open.
- **A GitHub job's first OIDC call never claims a queued server run.**
  `runForRepository` (`agent-auth.ts`) falls back to the oldest unclaimed run
  on the repository when a job's `workflow_run` id has not been recorded yet;
  a server run waiting for a slot has no `githubRunId` either, so without the
  `execution: { not: "server" }` guard a real job would read that run's
  context and mark it started out from under the slot queue.

## A container never takes the whole box

A server run's container gets a fixed ceiling: `RUN_CPUS` (2, or the machine's
own core count when that is lower) and `RUN_MEMORY_MB` (6144), passed to the
compose spec as `cpus`/`memoryMb` (`agent-server-executor.ts`). It does not
follow the limits set for interactive sessions. A run with no ceiling could take
all of the box Polaris itself runs on.

`startServerRun` is also bounded by `START_TIMEOUT_MS`: a container not up in
time aborts the daemon's command and closes the run with `RUN_START_TIMED_OUT`
(worded for the reader in `lib/agents/words.ts`), instead of holding the
request open for as long as a run could take.

## Closing a run as what its log actually says

Nothing reports how a server run ended but its own log - a GitHub-scheduled
job has a `workflow_run` to ask; this has nothing else. Closing every stopped
container as `failed` put "Agent run failed" on the bell under a review the
run had already posted.

`closeDeadServerRuns` (`agent-run-service.ts`) now reads the log through
`finishedCleanly` (`agent-server-executor.ts`): the runtime prints
`"Task complete."` only on the paths that delivered a result, and its
entrypoint prints `"::error::run failed"` for anything that failed after. A
log with the first and not the second closes the run `succeeded`; anything
else falls back to `lastErrorOf` and closes it `failed`, same as before.

A container still up past `runKeyExpiry` (the run's hour plus a five-minute
grace) is hung: its model key no longer works. The same pass reads its log,
stops it and closes the run by that log, so it cannot hold a slot until the
six-hour sweep. Calls to `closeDeadServerRuns` that overlap share one pass
(`coalescer`, `lib/coalesce.ts`), or a second call would find the container the
first just removed and close the run with no log to read.

## Timed from when it started, not when it was created

A server run can sit `queued` for a while before a slot is free, so its model
key (`runModelToken`, expiring at `runKeyExpiry` in `run-deadline.ts`) and its staleness
check (`sweepStaleRuns`, `agent-run-service.ts`) are both timed from
`startedAt`, not `createdAt` - a wait for a slot must not eat into the run's
model budget window or make it read as stuck before it has even started. The
run-context route (`api/agents/repo/[owner]/[repo]/run-context/route.ts`)
falls back to the current time for a run that has not started yet, since its
`startedAt` is still null.

## Machine room

Two runs is the ceiling, not a promise. Before a pass claims a run it asks
`machineHasRoom` (`lib/agents/run-admission.ts`) whether the machine has the
memory and the load headroom for one more beside the ones already holding a
slot; when it has not, the run stays queued in the database and a later pass
starts it. The first run on an idle queue always goes through. A machine that is
already drowning is relieved by `relieveHost`, which stops the newest run.
The `agent-pressure` cron job (`lib/cron/jobs.ts`) calls it once a minute, leased
for two so two processes never each stop a run for the same minute; the same
check is also behind `POST /api/cron/agent-pressure`, for an operator who would
rather drive the timing themselves.
