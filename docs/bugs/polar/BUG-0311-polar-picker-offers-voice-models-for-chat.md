# BUG-0311: Polar's picker offers voice and transcription models as chat models

- Area: Polar
- Status: Fixed, watching
- Reported: 2026-12-05, found while fixing BUG-0309
- Where: `dashboard/apps/web/src/lib/agents/endpoint-models.ts`, `dashboard/apps/web/src/lib/agents/model-kind.ts`

## What happened

A provider connected by API key lists every model its key can call through
`GET /models`, and the picker offered all of them. With a Groq key that meant
`canopylabs/orpheus-v1-english` (a voice), `playai-tts` and `whisper-large-v3`
(speech) beside the chat models; picking one ends the turn in an error.

## Cause

The public index's models pass `isUsableForAgents` (tool calls and a context
window), but a list read from a provider's own endpoint carries no such fields
and was taken whole. `holdsConversation` only applied to Automatic, and its
family list did not know Orpheus or PlayAI.

## Fix

`parseEndpointModels` skips an entry that is not a chat model (`listedAsChat`):
by the `type` the provider states (Venice, Together: `image`, `tts`,
`embedding`...), else by its family name. The families live in one place
(`NOT_CHAT_FAMILIES`) and Automatic's filter is built from the same list.

## Verify

`dashboard/apps/web/test/agents/endpoint-models.test.ts` - "leaves out what is
not a chat model". On a deployment: connect a Groq key and open the picker; no
Orpheus, PlayAI or Whisper entry.
