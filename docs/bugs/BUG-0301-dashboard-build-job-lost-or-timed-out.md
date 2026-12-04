# BUG-0301: the Dashboard CI build job keeps losing its runner or hitting its time limit

- **Area:** CI
- **Status:** Open
- **Reported:** 2026-12-04, seen by the integrator on #1348, #1351, #1353, #1355 and #1360

## What happened

On 2026-12-04 the `build` job of Dashboard CI failed seven times on pull
requests whose every other check passed:

| PR | Duration | How it ended |
|---|---|---|
| #1353 | 58 min | step `npm run build -w @polaris/web` never finished, no log |
| #1353 | 30 min | same, after a rerun |
| #1351 | 57 min | same |
| #1348 | 65 min | job cut at its 60 min `timeout-minutes` |
| #1355 | 65 min | job cut at its 60 min `timeout-minutes` |
| #1360 | 58 min | step `npm run build -w @polaris/web` never finished, no log |

A green build of the same app that day took 25 to 37 min (#1350, #1351 on a
rerun, #1356, #1359). Every rerun so far passed or is still running, and the
runs that failed had no error line: the build step simply stopped reporting.

## Why

Not confirmed. The pattern (no log, a stop near the hour, success on rerun)
fits a hosted runner being lost or starved while `next build` runs, on a day
the queue was saturated. BUG-0280 raised the limit from 40 to 60 min for the
slow end of the normal range; these runs are past that range, not inside it.

## What to collect if it happens again

The job id, its runner name and image version from the job's set-up step, how
long the build step ran before it stopped, and whether the same commit built on
a rerun. A build that fails the same way twice on one commit is not this bug.
