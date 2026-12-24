# BUG-0365: A Bedrock answer arrived all at once, and Polar never said why

- Area: Polar, AI providers
- Status: Fixed, watching
- Reported: 2026-12-10
- Where: `dashboard/apps/web/src/lib/polar/cloud-models.ts`,
  `dashboard/apps/web/src/lib/polar/bedrock-stream.ts`,
  `dashboard/apps/web/src/lib/polar/provider-failure.ts`,
  `dashboard/apps/web/src/app/api/polar/chat/route.ts`

## What happened

Chatting with an Amazon Bedrock model in Polar did not stream: the answer
appeared in one piece after a long wait. The same model streams in the AWS
console playground. The turn itself succeeded (the server logged
`polar: turn input ... tokens`, no error), and adding
`bedrock:InvokeModelWithResponseStream` to the IAM identity did not change it.
Polar gave no hint of where the time went.

## Cause

Not established for this report. What was found:

- Two documented refusals of a streamed call exist and were not named: an
  AccessDeniedException (403) when the identity lacks
  `bedrock:InvokeModelWithResponseStream`, and a ValidationException (400) for a
  model whose `responseStreamingSupported` is false
  (AWS ConverseStream reference). Both were shown as a generic failure, and
  neither was retried without streaming, which `Converse` allows with only
  `bedrock:InvokeModel`.
- Nothing in Polar's chat path between `streamText` and the browser holds the
  stream back for cloud providers only: the middleware every model goes through
  (tool rescue, control tags) forwards text as it arrives, and the stream
  transforms in the route pass chunks on.
- Reasoning is drawn inside the folded "work" group, closed, so a model that
  thinks for a long time before its first word shows no live text either way.
- There was no record of how an answer arrived, so "Bedrock sent it whole" and
  "Polar held it" could not be told apart.

## What has to change

- A model the AWS account is not entitled to ("is not available for this account", FTUFormNotFilled, MPAgreementBeingCreated) is read as the model, not the key: the chat says to request access in the Bedrock console or pick another model, with no "check your key" action.
- A refused stream is named: the missing action, or the model that does not
  stream.
- When the stream is refused before any token, the same request is asked once
  more without streaming and the whole answer is delivered, with a line under it
  saying it came without streaming and why. Never after a token was sent.
- Every turn logs how its answer arrived, for every provider: the number of text
  and reasoning deltas and the milliseconds to the first and the last of each.
  No content.

## How to tell it is fixed

Read the server log after a Bedrock turn: `polar: turn stream amazon-bedrock
text N deltas ...`. N above 1 with a spread between first and last means Bedrock
streamed and Polar passed it on; N of 1 means Bedrock sent it whole. With the
permission removed, the answer still arrives, with the notice.

## What was changed

- `bedrockStreamRefusal` (`provider-failure.ts`) reads the two refusals from the
  documented exception names and the action named in the message; the chat shows
  a specific sentence for each (en-US and es-ES).
- `bedrockStreamFallback` (`bedrock-stream.ts`) wraps every Bedrock model: a
  stream refused before opening is answered with `doGenerate` and delivered as
  a stream, and the answer's metadata carries why.
- `streamTiming` (`stream-timing.ts`) and the route log the per-turn stream line.
- Not verified: nothing was run against AWS or a container; the wording of the
  ValidationException for a non-streaming model is not documented by AWS, so it
  is matched by exception name plus a sentence about streaming not being
  supported. The cause of this owner's all-at-once answer is not yet known: the
  new log line tells whether Bedrock or Polar is holding it.

## Follow-up: the thinking was never drawn live

Compared with how OpenCode and the AI SDK handle Bedrock (the Converse
event-stream decoded frame by frame, reasoning deltas passed on as they come):
Polar's server path matches, and no AI SDK issue about Bedrock text arriving as
one chunk was found for `@ai-sdk/amazon-bedrock` 5.0.118 / `ai` 7.0.143.
The signing fetch returns the response untouched, so nothing there holds it.

What did hold the words back was the panel: the model's reasoning was drawn
inside the folded "work" group, which is closed while the turn runs, and with
`isStreaming` false. A model that thinks for a long time before its first
answer word therefore showed only the shimmer line, then the whole answer.

- Changed: while the last step is reasoning and no answer text has started,
  the work group follows the turn (open) and the reasoning is drawn open and
  streaming; the answer's first word folds both away
  (`polar-panel.tsx`, `thinkingLive`). Test: `test/polar/work.test.tsx`.
- Not verified: nothing was run against AWS. If the next `polar: turn stream
  amazon-bedrock` line still shows one text delta, Bedrock sent it whole.

