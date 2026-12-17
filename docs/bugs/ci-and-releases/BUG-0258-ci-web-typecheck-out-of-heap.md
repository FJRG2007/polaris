# BUG-0258: The web typecheck ran out of heap in CI and held back a publish

- Area: CI
- Status: Fixed, watching
- Reported: 2026-12-02 (publish run 46933109128 for b4845558e2; PR #1295 job 143699631589)

## Seen

The `typecheck, lint, test` job ended with exit code 134. The log shows
`FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed -
JavaScript heap out of memory` while `@polaris/web` ran
`tsc --noEmit -p tsconfig.typecheck.json`. In the publish run the image was
built but `held-back` kept it untagged, so no update reached installs. The
same job had passed on main for the same commit earlier, so it failed only
some of the time.

## Cause

The step gave Node 8 GB of heap (`--max-old-space-size=8192`). The web app's
typecheck, which also covers the app bundles, has grown to sit right at that
limit, so a run that uses a little more memory dies.

## Changed

- `.github/workflows/dashboard-ci.yml`: the main typecheck step gets 12 GB
  (`--max-old-space-size=12288`) of the runner's 16 GB (commit 36671a8c93).

## Verified

- Not yet: the next publish run on main is the check.

## If it happens again

The job's log around `FATAL ERROR`, which workspace was typechecking, and the
runner's memory. If 12 GB is not enough, split the web typecheck (app bundles in
their own `tsc` project) instead of raising the heap again.
