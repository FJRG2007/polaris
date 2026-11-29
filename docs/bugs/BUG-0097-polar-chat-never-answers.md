# BUG-0097: Polar stops answering in a chat for good, and an OpenRouter key with no credit is asked paid models

- Area: Polar (router, chat history)
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

Polar in Chat did not answer at all. The failure named OpenRouter and told the
reader to pick another provider by hand, though the account had free usage on
OpenRouter. The server log showed, many times, `polar: a turn failed at
OpenRouter (no status, other): Tool results are missing for tool calls ...`,
and a paid OpenRouter model refused with 402 "can only afford 50 ... This
account never purchased credits".

## Cause

- A turn stopped between a tool call and its result (stop pressed, restart,
  a step that failed mid-tool) stores the assistant's tool part without an
  output. `convertToModelMessages` turns it into a `tool-call` with no
  `tool-result`, and the AI SDK itself refuses that history before any
  provider is asked (`MissingToolResultsError`). It has no HTTP status, so it
  was filed under the chosen provider as `other`; and since the history is the
  same for every model, every later turn of that chat failed the same way.
  (`dashboard/apps/web/src/app/api/polar/chat/route.ts`, the
  `convertToModelMessages` call; the same gap in a resumed subagent run and a
  restored native transcript.)
- An OpenRouter key on an account that never bought credit was only known to
  be one after a paid model refused it with a 402, and the free models it
  could fall to were the one or two the catalogue listed - one shared `:free`
  model saturated upstream ended the turn
  (`dashboard/apps/web/src/lib/polar/models.ts`, `resolveAutomatic`).

## Changed

- `lib/polar/tool-pairing.ts` answers every tool call with no result by an
  error result "[Tool execution was interrupted before it returned a result]"
  (what OpenCode's `MessageV2.toModelMessages` and Claude Code send), moves a
  stray result back beside its call, drops an orphan result and a
  provider-run call with no result. It runs on the Polar chat route's
  messages, its final-answer step, the compatible API, resumed subagents,
  restored native transcripts, and on every call the router makes. Stored
  chats are repaired on the way out, so a broken chat answers on its next turn.
- `lib/polar/openrouter-free.ts` reads a key's standing from OpenRouter
  (`GET /api/v1/key`, `is_free_tier`, `limit_remaining`) and its free models
  that call tools (`GET /api/v1/models?supported_parameters=tools`, id ending
  `:free` or priced "0"), both cached. A key that cannot pay is noted as without
  credit before Automatic picks, so no paid OpenRouter model is asked, and up
  to three free models of a provider are planned behind a pick, so a 429 on
  one moves to the next in the same turn.
- When every model failed, the list of what each one said is open, and each
  key or credit refusal carries its own link to the key settings.

## Tests

- `test/polar/tool-pairing.test.ts`: a stored dangling tool call is refused by
  the SDK as stored and answers once repaired.
- `test/polar/openrouter-no-credit.test.ts`: an OpenRouter key without credit
  answers with a free model from the live list after a 429 on the first,
  never asking a paid one (fails without the `models.ts` change).
- `test/polar/router/dead-chain-to-free.test.ts`: paid 402 + suspended 429 +
  model 404 + Copilot 400 reach the free model in one turn, and the next turn
  skips the dead ones (the router already did this; kept as a guard).

## Not verified

Not run against the live OpenRouter API (no DNS on the development machine),
nor on the live install.

## If it comes back

The server log line `polar: a turn failed at ...`: "missing for tool calls"
means a history path that skips `withPairedToolCalls`; a 402 on a paid
OpenRouter model means `/api/v1/key` did not answer `is_free_tier`.
