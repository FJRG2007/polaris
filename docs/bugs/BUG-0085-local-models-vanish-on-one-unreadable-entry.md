---
id: BUG-0085
title: Every model on a computer vanishes from Polar's picker when one entry it announces cannot be read
status: fixed-watching
area: polar / local models
location: dashboard/apps/web/src/lib/polar/local-models/catalogue.ts
reported: 2026-11-29
fixed: 2026-11-29
fix_commit: "fix(polar): one unreadable local model no longer hides every model on that computer"
---

## What was seen

Found in review, not reported: a computer that served models through Ollama, LM Studio and the rest would offer none of them in Polar's picker as soon as its runner announced one entry this build could not read - a server kind added in a newer runner, or one model with an id past 200 characters.

## Cause (confirmed in code)

`servedBy()` parsed the whole `localModels` list with one schema, so a single bad entry failed the parse and the function answered an empty list for the computer. Runners and the dashboard update separately, so a newer runner is the normal case, not an edge.

## Fix

`servedBy()` reads each server and each model on its own, keeping the readable ones and leaving out only what it cannot read, within the same limits as the schema.

## Verified

`test/polar/local-models/model-state.test.ts` (failed before the fix, passes after), plus the existing `catalogue` and `install-rows` tests.

## Not verified

Not exercised with a real runner announcing an unknown server kind.

## If it happens again

The computer's stored `capabilities.localModels` and the runner's version.
