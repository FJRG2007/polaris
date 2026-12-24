# BUG-0367: The Stream 100 lost Slack and moved one channel under SteelSeries Sonar

- Area: Hercules Stream 100 plugin, per-app audio (Windows)
- Status: Fixed, watching (plugin 0.1.43, PR #1515)
- Reported: 2026-12-10
- Where: `crates/polaris-stream100/src/audio.rs`,
  `crates/polaris-stream100/src/native/windows.rs`

## What happened

- With SteelSeries GG / Sonar running, the plugin misbehaved: it did not pick up
  Slack, and Slack's knob could not control it.
- The master knob changed only part of what was heard.

## Cause

- The Calls knob followed a Polaris call alone whenever any Polaris audio
  session existed, even an idle one. The desktop app keeps an idle session open
  all the time, so the knob moved Polaris and never Slack or Discord.
- Sonar's own processes (`SteelSeriesSonar`, `SteelSeriesGGClient`, `audiodg`)
  and Hercules' `Stream-control` were classified as ordinary apps, listed, and
  could be moved by a knob.
- The master knob used the Windows default output, which under Sonar is the
  virtual "Sonar - Gaming" channel, so it moved one channel only.
- A process that could not be opened lost its name and dropped out of the list.

## What was changed

- Sessions carry an `idle` flag. Only an active Polaris session takes the Calls
  knob, and idle sessions stay listed and controllable.
- Audio managers and their helpers (`audiodg`, SteelSeries, Voicemeeter,
  Nahimic, Wave Link, Stream Control, Equalizer APO) are never moved or listed.
- When the default output is a channel of a virtual driver, the master knob
  moves every output channel of that driver except its microphone.
- A program's name falls back to the executable path in the session id.
- Tests for each, using the endpoint names from the reporter's machine.

## Not verified

- On the real device with Sonar, and during a Slack huddle.
