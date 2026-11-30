# BUG-0132: A device profile's "in a meeting" rule was on all day

- Area: Desktop / device plugins (Hercules Stream 100 profiles)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "most Hercules things do not work")

## Seen

A profile set to switch "in a meeting in another app" switched on as soon as
the desktop app started and never switched back, with no call or meeting
anywhere. On the owner's computer, Windows' own microphone record listed two
programs using the microphone at that moment while a video played in the
browser: SteelSeries GG's capture service and its game-sense service.

## Cause

The glance that profiles read (`GLANCE_SOURCE` in
`clients/desktop/src/main/game-detect.ts`) took every program in
`CapabilityAccessManager\ConsentStore\microphone` with a start and no stop as
a meeting. Background helpers (overlay and capture services, voice
assistants) hold the microphone all day with no window, so the first of them
was "the meeting" for good.

## Changed

- `game-detect.ts`: a desktop program counts only while a window of the same
  file is shown (EnumWindows, run only while such a program is found); one
  with no window is written `b` and kept only when it is a call app that keeps
  a call going from the tray (Discord, Zoom, Teams, Slack, Skype, Telegram,
  WhatsApp, Signal). Store apps are unchanged.
- Measured on the owner's machine: both SteelSeries services now read as
  background, the glance takes 8 ms including the first run.

## Test

`clients/desktop/test/main/plugins/profiles.test.ts`: "leaves out a background
program holding the microphone, unless it is a call app sitting in the tray"
and "tells a windowed desktop program from a background one in the shell".
