# BUG-0308: The web build lost its runner after an hour and held two pull requests back

- Area: CI
- Status: Open
- Reported: 2026-12-04, found by the integrator watching CI
- Where: `.github/workflows/dashboard-ci.yml`, job `build`

## What happened

On the night of 2026-12-04 the `build` job of Dashboard CI stopped on two pull
requests at once: #1364 (run 47436176501) and #1365 (run 47435365973). Both sat
in `npm run build -w @polaris/web` for close to an hour with no output. #1364's
job then ended with GitHub's annotation "The hosted runner lost communication
with the server. Anything in your workflow that terminates the runner process,
starves it for CPU/Memory, or blocks its network access can cause this error."
and no log; #1365's was canceled by hand at 56 minutes and rerun.

The same job took 22 to 33 minutes on the other branches that ran it that
evening (#1366, #1367, #1369, #1363), so it is not every build.

## What is known

- The job adds a 12 GB swap file before building. A build that runs past the
  runner's memory into swap can slow down far enough that the runner stops
  answering, which is what the annotation describes. Not confirmed: the runner
  left no log to show memory use.
- BUG-0258 is the same kind of failure in the typecheck step, fixed with a heap
  cap there. The build step has no such cap of its own.

## Done so far

Both jobs were rerun. Nothing in the workflow is changed yet.

## If it comes back

Look at how long `npm run build` ran before the runner was lost, and whether
the job started while several other builds were running. If it happens again,
cap the build's memory and record `free -m` during the build, so the next one
leaves evidence behind.
