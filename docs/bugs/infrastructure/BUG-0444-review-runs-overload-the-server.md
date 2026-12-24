# BUG-0444: Code review runs overload the server Polaris runs on

- Area: Agents
- Status: Fixed, watching
- Reported: 2026-12-22
- Where: dashboard/apps/web/src/lib/agents/run-admission.ts

## What was seen

- Reviews failing with `failed to create network polaris-agent-<run>_default: all predefined address pools have been fully subnetted`.
- The machine Polaris runs on at 100% CPU and 98% of its memory, load up to 56 on 16 cores, and the dashboard unreachable.
- No alert about the server, and dozens of "Agent run failed" notifications.

## Cause

Confirmed:

- A finished run's container and network were never removed; only sessions and sign-ins were swept.
- A run had no CPU or memory limit (`cpu.max` and `memory.max` were both `max`), and one was seen holding 5 GB.
- Nothing limited how many runs started at once. Every push to an open pull request starts one, so a few pushes in a row stack them.
- Nothing acted when the machine was overloaded, and no server alarm existed on the account.

Likely, not proven for the whole peak: runs started by pushes to several pull requests at the same time, next to the game server and the dashboard itself.

## What was changed

- Finished runs are removed, by the sweep and before the next run starts.
- A run is limited to 2 CPUs and 6 GB.
- A run starts only with room for it (runs in progress, free memory, load) and otherwise stays queued.
- Every minute, a drowning machine has its newest run stopped, one per pass, and the account is told. Apps and game servers are never touched.

## Verified and not verified

Verified by tests with a mocked machine and database. Not exercised on a real server: the limits, the queue and the watchdog.

Still open:

- The queue is in memory, so a restart drops queued runs; the stale sweep closes them.
- Overload with no agent run behind it is not acted on.
- A server has no CPU or memory alarm until somebody creates one.

## If it happens again

Note the time, the load and memory of the server, how many runs were running or queued, and which pull requests had just been pushed to. Turning code review off for the repository stops new runs.
