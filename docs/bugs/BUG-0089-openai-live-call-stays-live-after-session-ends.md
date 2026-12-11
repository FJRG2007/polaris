---
id: BUG-0089
title: An OpenAI live call stays "live" after OpenAI ends the session
status: fixed-watching
area: polar / live voice
location: dashboard/apps/web/src/lib/polar/realtime-link.ts
reported: 2026-11-29
fixed: 2026-11-29
fix_commit: "fix(polar): an OpenAI live call ends when its event channel closes"
---

## What was seen

Found in review, not reported: when OpenAI ends a Realtime session (its time limit, an error on its side), the call view kept showing the call as live while nothing was heard or answered.

## Cause (confirmed in code)

`openRealtimeLink()` watched only the peer connection reaching `failed`, which takes the connection's own timeout. The `oai-events` data channel closing, which carries every event of the session, was not handled.

## Fix

A closed event channel ends the call as failed (so the screen offers to start again); the handler is removed before Polaris closes the channel itself, so hanging up stays a hang-up.

## Verified

`test/polar/voice-realtime.test.ts` - "ends as failed when OpenAI closes the event channel" failed before the fix and passes after; "stays closed, not failed, when the person hangs up" passes.

## Not verified

No real OpenAI Realtime session was run to its limit.

## If it happens again

How long the call had been running, and whether the screen showed it as live or failed.
