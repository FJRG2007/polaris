# BUG-0373: Searching "aws" in the model picker found nothing

- Area: Polar
- Status: Fixed
- Reported: 2026-12-10
- Where: `dashboard/apps/web/src/components/polar/elements/model-selector.tsx`

## What happened

Typing "aws" in Polar's model picker listed no models, although Amazon
Bedrock was connected. Only "amazon" or "bedrock" found it.

## Cause

The search matched a model's name and id and its provider's name and id
("Amazon Bedrock", `amazon-bedrock`), never the names people commonly use
for a provider.

## Fix

Each provider carries the other names it answers to (`PROVIDER_ALIASES`):
aws and Amazon Web Services for Bedrock, gcp and Google Cloud for Vertex,
Microsoft for Azure, and a few more. They are searched like the provider's
name. Regression test: `dashboard/apps/web/test/polar/model-search-ranking.test.ts`.
