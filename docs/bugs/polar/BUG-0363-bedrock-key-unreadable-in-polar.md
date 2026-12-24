# BUG-0363: Polar could not answer with an Amazon Bedrock key that AWS accepts

- Area: Polar, AI providers
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/web/src/lib/polar/cloud-models.ts`,
  `dashboard/apps/web/src/lib/agents/cloud-credentials.ts`

## What happened

An Amazon Bedrock key was added in Polar and "Ergo 1.0 (Global)" was picked.
Every message ended in "Polar could not answer. Try again, or pick another
model." with nothing else. The same AWS account answered from the Bedrock
console's workbench, so the account and the model were fine.

The reporter also said that every new provider added to Polar has given
trouble, and Polar never says why.

## Cause

- The server logged `polar: unreadable cloud credential` for each message:
  `cloudLanguageModel` could not read the stored secret, so no request ever
  reached AWS.
- A cloud provider's secret (Bedrock, Azure, Vertex, Snowflake Cortex,
  DigitalOcean) is only readable when it was written by `writeCloudSecret`, as
  `{"kind":"cloud","credential":{method, region, ...}}`. Its only writer is the
  cloud accounts form (`lib/agents/cloud-accounts.ts`).
- Likely, not yet confirmed against the stored row: the key went in through
  another path (the generic key form or the marketplace's Bedrock card) that
  saved the pasted value as it was, with no method and no region.
- The chat replaced the reason with one generic sentence, so the person had no
  way to know the key itself was the problem.

## What has to change

- No path may store a cloud provider's key without going through the cloud
  form: method and region are required, and a raw pasted value is refused.
- A key already stored the broken way shows what is wrong and a button to edit
  it, instead of failing on every message.
- The chat says the real reason when it is one the person can fix: the key
  cannot be read, the region is missing, the model is not enabled in that
  account or region, or a global or cross-region inference profile needs its
  own id (the `global.` prefix) and a supported source region. No internals, no
  stack.
- Tests: a raw-secret Bedrock row gives that message instead of throwing; the
  save paths refuse a raw cloud secret; a global profile maps to its id.

## How to tell it is fixed

Add a Bedrock key from every place Polar offers one, then chat with a Bedrock
model, including a global inference profile. It answers, or it says what to
change and where.

## What was changed

- Every save path (`createModelKey`, `updateModelKey`) now refuses a bare secret for a cloud provider (`assertCloudSecretReadable`); the key actions answer with a sentence that points to the provider's own sign-in form.
- A row that is already unreadable throws `CloudCredentialError` (status 401), so the chat shows the existing "key" notice with its edit-key action instead of the generic sentence.
- Bedrock inference-profile and on-demand-throughput refusals are read as a model problem.
- Not verified: AWS documentation for the Ergo global profile id (mapping `global.amazon.ergo-1.0` left as it was); nothing was run against AWS or a container.
