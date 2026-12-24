---
id: BUG-0088
title: Two exchanges of a live voice call saved close together fork the chat
status: fixed-watching
area: polar / live voice
location: dashboard/apps/web/src/components/polar/live-voice-call.tsx
reported: 2026-11-29
fixed: 2026-11-29
fix_commit: "fix(polar): exchanges of a live call are saved one after another"
---

## What was seen

Found in review, not reported: after a live voice call in which Polar was asked something on screen while the person kept talking, a reload could show one of the spoken exchanges on a branch of its own instead of in line with the rest.

## Cause (confirmed in code)

`save()` in `live-voice-call.tsx` read the parent from the newest message on screen. Exchanges held back during a delegated turn are saved in one loop, before a render, so each read the same message and hung from it: the second one forked the thread. The saves were also sent at once, so the second could reach the server before the reply it should hang from, and two saves could both try to make the chat a call started.

## Fix

`liveParentId()` (`lib/polar/live-voice.ts`) hangs an exchange from the reply the call saved last while the screen does not show it yet. Saves go one after another.

## Verified

`test/polar/voice/live-parent.test.ts` failed before the fix and passes after.

## Not verified

No real voice call; the order of saves was not exercised against PostgreSQL.

## If it happens again

Whether Polar was asked something on screen during the call, and the order of the exchanges in the chat after a reload.
