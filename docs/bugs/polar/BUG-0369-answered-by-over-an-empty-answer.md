# BUG-0369: "Answered by" showed over an empty answer before the first word

- Area: Polar, chat panel
- Status: Fixed, watching (PR #1519)
- Reported: 2026-12-10
- Where: `dashboard/apps/web/src/components/polar/polar-panel.tsx`,
  `dashboard/apps/web/src/lib/polar/unanswered.ts`

## What happened

- Asking Ergo 1.0 on Amazon Bedrock, the thinking line vanished. "Answered by
  Ergo 1.0 (Global)" then showed over nothing for about 3 seconds before the
  text streamed, so it looked as if streaming did not work.

## Cause

- BUG-0365's timing line in the production log showed `text 19 deltas first
  2929ms last 3074ms, reasoning 0`. Bedrock does stream; the gap is the model's
  time to first token.
- The chat leaves "submitted" at the stream's first chunk, which carries only
  the model's name. That removed the thinking line and drew the model tag
  before any word.

## What was changed

- The thinking line also shows while the stream is open and the answer has
  nothing on screen yet. `showsNothingYet` checks for no text, reasoning, file,
  failure or step. "Answered by" waits for the same.
- Tests in `dashboard/apps/web/test/polar/unanswered.test.ts`.
