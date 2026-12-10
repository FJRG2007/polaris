# BUG-0366: Bedrock's picker offers ids the account cannot call

- Area: Polar, AI providers
- Status: Fixed, watching
- Reported: 2026-12-10
- Where: `dashboard/apps/web/src/lib/polar/models.ts`,
  `dashboard/apps/web/src/lib/polar/bedrock-picker.ts`,
  `dashboard/apps/web/src/lib/polar/bedrock-list.ts`,
  `dashboard/apps/web/src/lib/marketplace/bedrock.ts`,
  `dashboard/apps/web/src/lib/polar/provider-failure.ts`

## What happened

In Polar's chat on Amazon Bedrock, choosing "Qwen3 Coder Next" answered "The
provided model identifier is invalid." Before that, "Claude Opus 5.5 (EU)"
answered "not available for this account". The picker offered ids the account
cannot invoke as given.

## Cause

The picker's Bedrock list came from the public model index, which spans every
Region and every cross-region profile (`eu.`, `us.`, `global.` copies of one
model) at once, and the id sent to Converse was whatever the index carried.
Bedrock's own lists were never consulted for the chat: ListFoundationModels
(`inferenceTypesSupported` says whether a model is called by its id, ON_DEMAND,
or only through a cross-region profile, INFERENCE_PROFILE) and
ListInferenceProfiles (the profile ids the key's Region can call). Two things
follow: another geography's profile id, or a profile-only model sent by its
bare id, is refused by Bedrock with a ValidationException, and a model absent
from the account's Region is offered anyway.

Sources: AWS API reference, ListFoundationModels and ListInferenceProfiles;
User Guide, "Supported Regions and models for inference profiles".

## What has to change

- For a Bedrock key the picker lists what that key's account can call in its
  Region, from its own two lists, kept per key (stale-while-revalidate, read
  again daily and when the key is saved, never waited on by the picker).
- Each model is sent under the id Converse accepts: its own id when ON_DEMAND,
  otherwise the Region's geography profile, then global. LEGACY models are
  dropped, and a profile in the picker label reads "(EU)", "(Global)".
- When the lists cannot be read (the key lacks bedrock:ListFoundationModels),
  the index's list stands with other Regions' profile ids dropped and known
  profile-only models sent through this Region's profile, and the picker says
  which permissions the key needs.
- "The provided model identifier is invalid" is read as the model not being
  offered under that id in this Region for this account, never as the key.

## How to tell it is fixed

Open the picker with a Bedrock key: every model answers. With the list
permissions removed, a note under Amazon Bedrock names them. Pick a model the
Region does not serve: the chat says to pick another model, with no "check your
key" action.

## What was changed

See the pull request.
