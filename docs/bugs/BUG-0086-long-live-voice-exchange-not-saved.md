---
id: BUG-0086
title: A long exchange in a live voice call is not saved to the chat
status: fixed-watching
area: polar / live voice
location: dashboard/apps/web/src/lib/polar/live-voice.ts
reported: 2026-11-29
fixed: 2026-11-29
fix_commit: "fix(polar): a long exchange in a live call is still saved to the chat"
---

## What was seen

Found in review, not reported: after a live voice call in which one side spoke at length (a long story read aloud, several minutes of dictation before the reply), the call showed that the exchange was not saved and the chat had nothing of it after a reload.

## Cause (confirmed in code)

`ledgerStep()` joins every transcript fragment of a side into one line, with no ceiling, while `/api/polar/voice/live/turn` refuses a line over `LIVE_LINE_MAX` (8,000 characters). Gemini Live sends its transcript in many small pieces, so a long answer grows past the limit and the whole save is answered 400.

## Fix

Each side of an exchange is cut to `LIVE_LINE_MAX` (from its start, ending in `...`) before it is saved, so the route accepts it.

## Verified

`test/polar/voice/live-voice.test.ts` - "pairs into an exchange the turn route still accepts" failed before the fix and passes after.

## Not verified

No real OpenAI Realtime or Gemini Live session was run.

## If it happens again

How long the call's exchange was, the provider, and the status `/api/polar/voice/live/turn` answered.
