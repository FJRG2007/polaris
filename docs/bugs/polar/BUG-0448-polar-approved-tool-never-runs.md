# BUG-0448: A tool Polar was allowed to run never ran

- Area: Polar
- Status: Fixed, watching
- Reported: 2026-12-24 (owner)
- Where: `dashboard/apps/web/src/lib/polar/tool-pairing.ts`,
  `dashboard/apps/web/src/app/api/polar/chat/route.ts`

## Seen

- "Turn off the living room lights": Polar found the switch, asked to run it,
  was allowed, then answered that the order had not run and the lights were
  still on. Same with every model, ChatGPT plan ones included.
- The stored message kept the call at `approval-responded`, with no result, and
  the device had no event for it.

## Cause

The repair for BUG-0097 (`withPairedToolCalls`) runs on every turn's messages
before `streamText`. A call waiting for approval has no result yet, so the turn
that carried the answer got a synthetic "interrupted" result for it. The AI SDK
runs an approved call only while it has no result (`collectToolApprovals`), so
it skipped it silently. The same repair hid the SDK's own "denied" result for a
refused call.

Every call that needs approval was affected, since 2026-11-29.

## Changed

A call whose approval is answered in the last message, and has no result, is
left alone. Every other unanswered call is still repaired, including one on a
card the person wrote past.

A call already stored this way is not run late: ask again.

## Verified

Route tests with the real `streamText` and a mock model: an allowed call runs
once and not again on the next turn, a refused one never runs and the model is
told it was denied, and a card written past does not run. The first of these
fails without the fix. Not exercised against a running deployment.

## If it happens again

The stored parts of the answer (state and whether there is an output), and
whether anything added a `tool-result` for the call before `streamText`.
