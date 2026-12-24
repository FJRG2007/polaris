# BUG-0309: A Venice AI pick answered "Venice AI could not answer", and a picked model was answered by another

- Area: Polar
- Status: Fixed, watching
- Reported: 2026-12-05, by the owner
- Where: `apps/web/src/lib/polar/router/chain.ts`, `apps/web/src/lib/polar/models.ts`,
  `apps/web/src/lib/polar/compat/run.ts`, `apps/web/src/lib/polar/provider-failure.ts`

## What happened

1. In Polar, a Venice AI model answered "Venice AI could not answer. Try again,
   or pick another model." Venice showed the key used for it as "Never used".
2. Earlier, in Polar Code, a Venice model was picked and the answers plainly
   came from another model: asked who it was, it named something else.

## Cause

The request Polar builds for Venice was correct: `POST
https://api.venice.ai/api/v1/chat/completions`, `Authorization: Bearer <key>`,
the model id exactly as Venice lists it (`z-ai-glm-5-3-flash`). A unit test now
asserts that shape.

The live server's log for the owner's turns (2026-12-05, 00:23 to 00:26 UTC)
showed what went wrong after that:

- `00:23:04 polar: venice/deepseek-v4-1-flash-uncensored refused (402, credit):
  {"error":"Insufficient USD or Diem balance to complete request. ..."}`. Venice
  accepted the key and refused the call because the account has no balance.
  That is why the key reads "Never used": no call on it was ever billed.
- That refusal cooled Venice down. On the next turns the router stepped over
  the cooling Venice step without asking it, and walked the stand-ins from
  Automatic's plan. One of them was Groq's `canopylabs/orpheus-arabic-saudi`, a
  text-to-speech model, which answered `400 "does not support chat
  completions"`.
- A 400 from a stand-in when no step before it had been refused ended the turn
  at once, without recording the refusal. The failed turn then named the model
  picked: `polar: a turn failed at Venice AI (400, other)` three times, with the
  request going to `https://api.groq.com/openai/v1/chat/completions`. So the
  reader saw Venice blamed, in the vaguest wording, for Groq's refusal, and
  Venice was never asked again.
- `followedBy` also told the router that Polar had chosen the first step for
  every turn, a hand pick included, which is what let the picked step be passed
  over.
- Polar Code sessions call Polaris's compatible API, which resolved every named
  model with `fallBack: true` plus the free Zen stand-in. When the picked model
  failed, another model answered and nothing in the session said so: the routing
  headers that name the answering model are not shown in a Polar Code
  transcript.

## Fix

- A model picked by hand is asked on every turn, even while it cools from an
  earlier refusal, before any model the person did not pick. `followedBy` passes
  Polar as the chooser only for Automatic.
- A stand-in's own refusal is recorded before it ends a turn, so the failure
  names the model that refused (and the Polar panel lists every model asked).
- A Polar Code session that names a model gets that model only (`exact` in
  `resolvePolarModel`, `exactPick` in `compat/run.ts`): no fallback list and no
  free stand-in. Its failure says which provider and model refused. API-key
  callers keep their fallbacks, named in the routing headers; the Polar panel
  keeps its labeled stand-ins ("X was not available, so Y answered").
- Venice's documented refusals are read for what they are: 402 "Insufficient
  USD or Diem balance" and the key spend limits as out of credit, 401
  "Authentication failed" and an inactive key as the key, 402 "Authentication
  required" (no key sent) as the key, 401 "only available to Pro users" as a
  paid model, 404 and "does not support chat completions" or "doesn't support
  this endpoint" as a model it does not serve, overloaded and at capacity as
  busy, offline and failed inference as down.
- The Polar panel's failure names the model that failed beside its provider and,
  on the reader's own key, shows the provider's own sentence, scrubbed of
  anything shaped like a key, token, id or email.

## Not verified

No live call to Venice was made from the development machine (no Venice key
there). The fix is verified by unit tests of the request shape, the error
mapping, the router and the resolver, and against the refusals the live log
recorded.

## Still open

The models a provider lists to a key (`key-models.ts`) include models that are
not chat models, such as Groq's text-to-speech `orpheus` models, and Automatic
can plan them. They are now read as "does not offer this model" and passed
over, but they should not be offered for chat at all.
