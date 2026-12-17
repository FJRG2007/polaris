# BUG-0174: Viewers heard themselves inside a screen shared with audio

- Area: Calls, screen sharing (web and desktop)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: sharing a screen or window with audio echoes the call back to everybody watching; Discord does not)

## Seen

When somebody shared a screen or a window with its audio in a Polaris call,
everybody watching heard their own voice, and the rest of the call, a moment
later inside the shared stream. Discord sends only the shared program's sound
for a window, and the system's sound without its own call playback for a whole
screen.

## Cause

The share's sound was a loopback of everything the computer plays, which
includes the call's own playback:

- Web (`call-media.ts`): `getDisplayMedia` asked for `systemAudio: "include"`
  and nothing that left the page's own audio out. `suppressLocalAudioPlayback`
  was also placed at the top level of the request, where it is not a
  constraint and was ignored.
- Desktop (`clients/desktop/src/main/screen-share.ts`): the display media
  handler answers `audio: "loopback"`, the whole Windows mix. Electron only
  swaps that for Chromium's process-excluding loopback
  (`loopbackWithoutChrome`) when the page asks with `restrictOwnAudio`
  (electron/electron#52455, backported to 44 in #52534, shipped in 44.0.0;
  the app is on 44.3.0). The page never asked.

## Changed

- New `dashboard/apps/web/src/app/(app)/chat/share-audio.ts`:
  - `screenAudioRequest()` builds the sound half of the request: raw audio,
    `restrictOwnAudio: true` and `suppressLocalAudioPlayback: false` inside
    the audio constraints, `systemAudio: "include"`, and `windowAudio:
    "window"` so a shared window sends only that program's sound where Chromium
    can.
  - `canLeaveOwnAudioOut()` asks for `restrictOwnAudio` only where the system
    has the mechanism: Windows 11 (client-hint platform version 13+; WASAPI
    process loopback with `PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`),
    macOS 14.2+ (audio taps), ChromeOS. Chromium opens `loopbackWithoutChrome`
    without checking the OS, and on Windows 10 that device fails to open, so
    asking there would cost the share its sound.
  - `ownAudioOf()` reads the opened audio device (`loopback`,
    `loopbackWithoutChrome`, `applicationLoopback:*`,
    `restrictOwnAudioBrowserLoopback:*`) to tell whether the call is in it.
- `call-media.ts` `openScreen()` uses the request above; the desktop app goes
  through the same `getDisplayMedia` call, so its existing `"loopback"` answer
  now opens the process-excluding device. No desktop file changed.
- `use-sfu-call.ts`: when the opened sound still carries the call (Windows 10,
  or a browser or desktop app older than the constraint), the person sharing
  gets a toast saying viewers may hear themselves and how to avoid it
  (`callRoom.shareSoundHasCall.system` / `.app`, en-US and es-ES).
- Tests: `dashboard/apps/web/test/chat/share-audio.test.ts`,
  `dashboard/apps/web/test/chat/call-screen.test.ts`.

## Not verified

Real audio was not exercised: no Windows share with sound was captured and
listened to, on Windows 10 or 11, in a browser or in the desktop app. The
device ids and the Electron mapping come from Chromium's
`audio_device_description.cc`, `desktop_capture_devices_util.cc` and
Electron's own spec for #52455. On Windows 10 the plain loopback is kept, so
the echo remains there and is announced rather than removed; ending it would
need a per-app capture the OS does not offer before process loopback.

## If it happens again

Collect the sharer's OS version, browser or desktop app version, what was
shared (screen, window, tab), and the audio track's `getSettings().deviceId`
from the console.
