# BUG-0494: Automation branches ran one after another

- Area: dashboard / automations
- Status: Fixed
- Reported: 2026-12-27
- Where: `dashboard/apps/web/src/lib/automations/engine.ts`

## What happened

A scene that turns off three lights did it one light at a time, each step
starting when the one before had finished. Branches that fan out from the same
point were expected to happen together.

## Cause

The stepper picked one ready step per loop iteration and waited for it before
looking for the next, whatever the shape of the graph.

## Fix

Every ready step that no Join holds now executes together, up to 8 per run, and
the state is read again once all of them are done. A batch never exceeds the room
left in the run's step and data limits. A Stop runs alone in its turn, and one
call to another automation is admitted at a time. A failure ends its Try or its
lane only after the steps beside it are done, every step left `running` by a
dead process is recovered before the lane ends, and a failure that a crash kept
from ending the lane is acted on at the next claim.

n8n (its "v1" execution order) runs branches one after another; Home Assistant
(`parallel:` in scripts), Node-RED (one message per wire, asynchronous nodes
overlapping) and Temporal (activities scheduled together) let them overlap, which
is what is done here.

## Tests

`test/automations/engine.test.ts`, "independent branches": both branches
`running` at once and the Join waiting for both, a chain still in order, the
step limit against a batch, a failure beside a step still running, recovery of
several cut-off steps, and a crash between a failure and the end of the run.

## Not verified

Not exercised against a real database, a deployment or real devices.
