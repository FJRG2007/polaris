# BUG-0324: A MyInstants sound played in a call mostly showed no speaker over the player's face

- Area: Chat, calls, soundboard
- Status: Fixed
- Reported: 2026-12-06, by the owner
- Where: `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts` (`show`), `dashboard/apps/web/src/app/(app)/chat/soundboard-player.ts`

## What happened

A sound played from a space showed its emoji over the face of whoever played
it. A sound from the online library (MyInstants), which has no emoji and shows a
speaker instead, mostly showed nothing.

## Cause

Every cue came off three seconds after the play arrived. A space's sound is a
short cut clip that starts almost at once; a MyInstants sound is played whole,
so each listener first fetches the full file, and it often started after the
three seconds were up - the cue was already gone, or flashed before any sound.

## Fix

A sound's cue now stays for as long as that person's sound is still being
fetched or still sounding here (`clipBusy`), with three seconds as the least and
30 seconds as the most. Reactions and a listener who hears nothing (muted,
deafened) keep the three seconds.
