# BUG-0470: Polar asked for a form instead of creating the automation, blamed the wrong provider, and wrote the time zone into the message

- Area: Polar (chat, Automatic, Automations "Ask Polar")
- Status: Fixed, watching
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/web/src/lib/polar/automatic.ts`, `dashboard/apps/web/src/lib/polar/models.ts`, `dashboard/apps/web/src/app/api/polar/chat/route.ts`, `dashboard/apps/web/src/app/(app)/automations/polar-assist.tsx`

## Seen

- Asked from Automations to create a cinema mode, Automatic chose Nova Micro, which answered with a form asking for what the message already said, and repeated the form as text.
- Another turn ended with "The model did not answer (Amazon Bedrock, Ergo 1.0 (Global)): the account is out of credit". The Bedrock account has credit.
- The message sent from Automations carried "(Time zone: ...)" in the person's own words.

## Why

- Automatic's rule against models too small for tools only read a parameter count from the name. Nova Micro and the nano tiers state none, so a first turn's cheapest-first order landed on them.
- Server log: Bedrock refused with 429 (rate), the turn moved on to Venice, and Venice refused with 402 (no balance). The failure was classified from Venice's error but named after Bedrock, the step that had answered an earlier step of the same turn.
- The Automations assist put the browser's zone into the prompt text because the chat never sent it otherwise, and a person on the automatic zone was treated as UTC.

## Fix

- A turn with tools leaves micro and nano tiers out while a larger model is available (`tooSmallForTools`).
- The form tool is told never to ask for what the person already said or to confirm what they asked.
- A failed turn names the last model refused after the last answer, with every refusal listed.
- The chat sends the browser's time zone; the server uses the person's chosen zone, else that one, and states it in the system prompt. The assist no longer writes it into the message.
- Tests: `test/polar/automatic.test.ts`, `test/polar/automatic-fallback.test.ts`.

## Not verified

The same request answered end to end on the server after this is deployed. `chat-route.test.ts` and `automatic-fallback.test.ts` do not load with the local dependencies (pre-existing mock errors); CI runs them.
