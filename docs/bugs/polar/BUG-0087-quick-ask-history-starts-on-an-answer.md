---
id: BUG-0087
title: A long Quick AI conversation sends its history starting on Polar's answer
status: fixed-watching
area: polar / quick ai
location: dashboard/apps/web/src/lib/polar/quick-ask.ts
reported: 2026-11-29
fixed: 2026-11-29
fix_commit: "fix(polar): a quick answer's history starts on a question and alternates"
---

## What was seen

Found in review, not reported: a Quick AI conversation in the search panel that grew past 40 turns, or one where an answer failed and was asked again, sent the model a history that started on Polar's own answer, or held two questions in a row.

## Cause (confirmed in code)

`quickTurns()` dropped empty turns (a failed answer) and then kept the newest 40 with `.slice(-40)`. With 41 turns the cut starts on an answer; a failed answer leaves two questions side by side. Anthropic's Messages API is trained on alternating turns and merges consecutive ones (platform.claude.com/docs/en/api/messages); Gemini asks for `user` and `model` to alternate (ai.google.dev/api/generate-content). The route accepted whatever the panel sent.

## Fix

`alternatingTurns()` drops answers before the first question and joins two turns of one side. The panel applies it after the cut, and the service applies it again to what any client sends.

## Verified

`test/polar/quick-ask/turns.test.ts` failed before the fix (history started on `assistant`) and passes after.

## Not verified

No request was sent to a real provider.

## If it happens again

The provider and model, and how many turns the quick conversation had.
