# BUG-0485: Building an automation with Polar ended on a context-length error and read the owner's mail

- Area: Polar, Automations
- Status: Fixed, watching
- Reported: 2026-12-26, by the owner: "Build with Polar" for "Modo cine" answered `400: maximum context length is 32768 tokens ... 123232 input tokens`
- Where: `dashboard/apps/web/src/lib/polar/chain.ts`, `dashboard/apps/web/src/lib/automations/automation-request.ts`

## What happened

The request fell back through five providers to a stand-in model with a 32K
window, which refused a 123K-token prompt with a 400; the turn ended there. Before
that, Polar searched mail and tasks (orders, a kitchen note) that had nothing to
do with the automation. "Build with Polar" also needed Enter pressed by hand, and
the draft turned lights off one after another instead of all at once.

## Cause (confirmed in code against the prod message)

- The stand-in model had no known context window, so the chain let it take the
  call, and a 400 that is not a routing error ended the turn.
- `polaris_search` was still offered on automation-building turns, and the model
  used it.
- Auto-send fired before the model choice loaded; `submit()` returned silently.
- The prompt did not say that independent steps fan out from the trigger.

## Fix

A context overflow routes to the next model in the chain and remembers the size
that overflowed, for that turn, with no cooldown. Search tools are left out of
building turns. Auto-send waits for the model choice. The prompt asks for
independent steps in parallel. Shipped in #1948.

## Tests

New chain tests (overflow moves to a larger model without a cooldown; a longer call
skips it later; a shorter one still reaches it) and an automation-request test for
the search tools.

## Not verified

The Enter fix comes from reading the code, not a browser. The owner has not built
the draft again since the update.

## If it happens again

Check which model answered and its known window. A model with no window recorded
is the first suspect.
