# BUG-0093: Trying a failed answer again forgets what it asked, and offers the model that failed

- Area: Polar
- Status: Fixed, watching
- File: dashboard/apps/web/src/components/polar/polar-panel.tsx (`retryTurn`, `failedOn`)
- Date: 2026-11-29

## What happened

1. "Answer again" with "Add details" (or shorter) that failed, then Try
   again, came back as a plain answer: the longer or shorter request was gone.
2. "Answer again" on another model that failed offered "Try with" that same
   model, because the notice compared against the chat's model, not the one
   the turn ran on.

## Cause

The transport reads the one-turn refinement once and clears it, so the retry's
`chat.regenerate()` sent none. `failedModel` was always `choice.model`, while
the failed turn ran on `turnChoice`.

## Fix

The transport records what each request actually asked for (`sentTurn`: the
refinement and the model). Try again puts the refinement back before
regenerating, and the newest failure is described against the model that was
really sent. A chat reopened later falls back to the chat's model, as before.

## Test

test/polar/answer-actions.test.tsx, "trying a failed answer again" (both cases
failed before the fix).
