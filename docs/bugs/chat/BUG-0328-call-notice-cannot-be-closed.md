# BUG-0328: A call notice cannot be closed, and a refused camera is said in English

- Area: Chat, calls
- Status: Fixed
- Reported: 2026-12-07, by the owner: "Your camera is busy - another application is holding it. Close it, or pick a different device, and rejoin." stayed on the call with no way to close it, in English on a Polaris set to Spanish
- Where: `dashboard/apps/web/src/app/(app)/chat/call-notice-strip.tsx`, `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts`, `dashboard/apps/web/src/app/(app)/chat/call-media.ts`

## What happened

The call's notice strip only drew a close button for the two notices that
brought their own (no sound, quiet microphone). Everything else - an error the
call said in a sentence of its own, a lost call server, a microphone diagnosis,
a slow line, a share that stopped updating - stood until its cause went away,
and for a refused device nothing ever took it back: picking another camera that
then opened left the "busy" sentence on top of the call.

The sentence itself was built in English by `refused()` in `call-media.ts`,
although `chat.media.refused.<kind>` already had it in both catalogs. Four more
sentences the call hook set (microphone not sent, video made smaller, call
server unreachable, device not opened) were English literals too.

## Fix

- Every notice in the strip can be closed. A closed notice stays closed while
  that exact sentence stands, and is shown again when it changes or when it
  goes and comes back. The microphone button keeps its mark: closing the line
  is not the microphone working again.
- `refused()` returns what was refused and why; the call words it with
  `chat.media.refused.<kind>` in the reader's language. The four literals moved
  to `chat.callNotices.*` in en-US and es-ES.
- A device that opens after all - another camera picked, the camera turned on,
  a share started, the microphone repaired - takes back what was said about it,
  and only that.

Pinned by `test/chat/call-notice-strip.test.tsx` and
`test/chat/call-media-refused.test.tsx`.

## Not verified

Not exercised in a live call with a camera held by another application; the
behavior is covered by the hook and component tests only.
