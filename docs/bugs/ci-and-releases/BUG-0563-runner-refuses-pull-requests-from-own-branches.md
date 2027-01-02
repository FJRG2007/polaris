---
id: BUG-0563
title: A Polaris runner refuses every pull request, including the ones from the repository's own branches
status: fixed-watching
area: runners
location: dashboard/packages/core/src/runner-policy.ts
related:
  - dashboard/packages/core/test/runner-policy.test.ts
reported: 2027-01-01
fixed: 2027-01-01
fix_commit: "fix(runners): a pull request from the repository's own branch runs on its runners"
---

## What was seen

The first job sent to a runner failed in "Set up runner" with "Polaris could not
tell whether this pull request comes from a fork, so it did not run it." The
pull request came from a branch of the same repository.

## Cause

The guard reads the event with the Node the runner ships in its `externals`
folder, and looked for it from the current folder when `RUNNER_ROOT` is not set.
The runner does not set it, and starts the hook in the job's workspace. The
runner image has no other Node, so nothing was found and the guard refused.

The tests passed because the machine running them has Node on its `PATH`.

## Fix

The guard looks beside itself first: it is written into the runner's own folder
on a container, a server and a virtual machine alike. A fork is still refused,
and so is an event that cannot be read.

Run inside the real runner container: the old guard refuses a pull request from
the repository's own branch, the new one accepts it and refuses a fork's.

## If it happens again

The job's "Set up runner" step, and whether `externals/node*/bin/node` exists
next to `polaris-guard.sh`.
