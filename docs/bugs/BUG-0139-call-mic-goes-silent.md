# BUG-0139: In a call, a participant's microphone went silent on its own

- Area: Chat (calls)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner, for a participant: "my mic turns off without me pressing anything"; the others saw their microphone icon as on while hearing nothing; a specific microphone was selected, not the system default)

## Seen

Mid-call, a participant stopped being heard. Their own mute button still said
the microphone was on, and everybody else saw it as on too. Nothing on screen
said why, and nobody could tell afterwards what had happened.

## Cause

Every path that silences the microphone without a press, checked in
`dashboard/apps/web/src/app/(app)/chat/`:

1. **The browser or the system took the microphone and nothing reopened it.**
   `use-sfu-call.ts` listened to no `ended`/`mute` event on its own
   microphone track and to no `devicechange`. A Bluetooth headset switching
   to its call profile, a device unplugged, another application or the
   privacy switch ends (or stops delivering) the track. With noise
   suppression on, the published track is the filter's output, which never
   ends: it carried silence with the publication unmuted - the reported
   symptom. Without the filter, the call client (livekit-client 2.23,
   `LocalParticipant.handleTrackEnded`) mutes a track it did not open
   (`isUserProvided`), which reads to everybody as a self-mute. The only way
   back was pressing a button that already said "on".
2. **The noise filter could stay silent under a live microphone.** Its stall
   watch only notices a context that stops keeping time (polled every 2 s,
   reported after three misses, silently). A suspended or interrupted context
   was not resumed when it happened, and a graph running but outputting zero
   was never noticed. Falling back to the raw microphone said nothing.
3. **Voice activity muted for good after the first pause.** `voice-gate.ts`
   measured the very track it disables when it closes; a disabled track reads
   as silence, so it never heard the next word.
4. **A device swap left the call watching the old track.** `chooseDevice`
   never updated `micTrack`, so voice activity (and the new watch) listened to
   a stopped device after a swap.
5. **Pressing unmute on a dead track kept the person muted.** The reopen used
   the state the dead track was left in, and the remembered mute was not
   cleared.
6. **The mute shortcut could fire while typing.** A rebound shortcut matched
   AltGr characters (Windows reports AltGr as Ctrl+Alt, so "@" on a Spanish
   keyboard is a Ctrl+Alt chord), dead keys and input-method composition.
   The default F9 does not type anything.

Checked and not a cause: there is no "mute on join over N" rule; a
moderator's mute (`serverMuted`, carried to the next seat in the same space)
and a stage's audience are deliberate and shown; a reconnect republishes the
current state rather than the remembered one; a combined-audio companion only
goes quiet after the person accepted it.

## Changed

- `mic-watch.ts` (new): `watchMic` reports a track the browser ended, or one
  delivering nothing for 4 s (a short Bluetooth switch is let through);
  `reacquireMic` reopens the same device, then the system's; `deviceGone`;
  `swallowedVoice`.
- `use-sfu-call.ts`: the microphone is reopened automatically on any of
  those, keeping the person's own mute choice, with a notice in the call
  ("reconnected", "switched to the system microphone", or "could not open
  another one" - then shown as off with the reason). A filter that swallows
  a voice (device hearing speech, wire at digital zero for 3 s) is rebuilt,
  and on a second time the raw microphone is sent with a notice. A swap now
  updates `micTrack`. Unmute on a dead track comes back live.
- `mic-filter.ts`: the context is resumed on `statechange`, not only on the
  next poll.
- `voice-gate.ts`: voice activity measures a live copy of the track.
- `call-hotkeys.ts`: AltGr, dead keys and composition are never the shortcut,
  and a shortcut that types text is left to the field being typed in.
- `mute-cause.ts` (new), `call-peer-state.ts`, `call-room.tsx`: each browser
  says what turned its microphone off and when (`muteCause` attribute: you,
  deafen, moderator, stage, room audio, remembered, push to talk / voice
  activity, device lost). Hovering a participant's crossed microphone shows
  it. Every recovery is also logged in the browser console with a `call:`
  prefix.

## Verified

- `test/chat/call-self-mute.test.tsx`: voice activity reopens after closing
  (fails on origin/main); the AltGr and dead-key cases (fail on origin/main);
  ended and long-silent tracks are reported, short blips are not; reopen
  order; unplugged versus hidden device lists; the filter-silence rule; the
  mute reason travels to the tile.
- Not exercised: real devices (Bluetooth, unplugging, OS privacy), a real
  LiveKit server, and the browsers' AudioContext interruptions. Docker is not
  available on the development machine.

## If it happens again

In the call, hover the participant's crossed microphone: it says who or what
turned it off and when. If their icon is not crossed but they cannot be heard,
their own call shows a notice when the microphone was reconnected or the
filter was dropped; the participant's browser console has the `call:` lines.
