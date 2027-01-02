---
id: BUG-0565
title: Runs on a Polaris runner have no workflow, branch or commit, and a quick one says "Never started"
status: fixed-watching
area: runners
location: dashboard/apps/web/src/lib/runners/local-runner-host.ts
related:
  - dashboard/apps/web/src/lib/runners/runner-reconciler.ts
  - dashboard/apps/web/src/lib/runners/runner-host.ts
  - dashboard/apps/web/test/runners/resource-start.test.ts
reported: 2027-01-01
fixed: 2027-01-01
fix_commit: "fix(runners): a job says what it is while it runs, and a quick one is not a failure"
---

## What was seen

Every row under Apps > Runners > Runs without a workflow, branch or commit, a
running job titled "A job that never started", and a job that passed in 9 seconds
listed as "Never started" with a line of the runner's log as the reason.

## Cause

- The guard prints what the job is before its first step, and the runner then
  prints thousands of lines. Polaris read the last 200 when the runner ended, so
  the record was never among them. Ten rows out of ten were empty.
- A runner no pass had seen connected was recorded as failed. Passes are about
  half a minute apart, and a job can start and end between two.

## Fix

- The whole log goes by and only the record and the end are kept.
- The record is read as soon as the runner is seen working, so the screen says
  what it is doing, and a log that is rotated later loses nothing.
- A runner that left a record was given a job, so it did not fail to start.

A virtual machine is still read only when it is put away.

## If it happens again

Whether the container's log holds a line with `::polaris-job::`.
