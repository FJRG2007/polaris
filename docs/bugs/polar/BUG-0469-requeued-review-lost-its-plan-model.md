# BUG-0469: A review that waited for its turn failed asking for gateway settings

- Area: Code review (repository runs on a ChatGPT plan)
- Status: Fixed, watching
- Reported: 2026-12-25 (owner, pull request #1863)
- Where: `dashboard/apps/web/src/app/api/agents/workflow-run/[runId]/route.ts`

## Seen

The Polaris review of #1863 (and #1862) ended with "OpenAI-compatible model
selected but required configuration is missing: OPENAI_COMPATIBLE_BASE_URL, ...
add it as a secret at github.com/...". The repository reviews on a ChatGPT plan,
which nobody configures as a gateway. Reviews started a minute later (#1864,
#1865) loaded their settings and ran.

## Why

A repository run on a model only this instance reaches is stored as
`polaris/<provider>/<model>`, and the run-context route hands such a run this
instance's model API as its endpoint. When the run reported back, the route that
records its progress overwrote the stored model with the name the runtime used
for that endpoint, `openai-compatible/<provider>/<model>`. Both runs had been put
back in the queue (the plan's limit on 2026-12-23/24), and a run that starts
again reads its model from its row: the endpoint's name is not an instance model,
so no endpoint was handed over and the runtime asked for gateway settings.

## Fix

- The progress route keeps an instance model as it was stored; a provider run
  still records the model it actually ran on.
- Test: `test/agents/run-report-keeps-instance-model.test.ts`.

## Not verified

A review that is held for a plan limit and then started again, on the server.
