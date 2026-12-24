# BUG-0285 - A Stream 100 knob turned down is back at 100% the next day

- Reported: 2026-12-03 (owner, plugin 0.1.31)
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not exercised on a real Stream 100: no device on the
  development machine)

## What was seen

The Calls knob was turned down to 3%. The next day, after turning the computer
on, the call apps played at 100% again.

## Cause

A knob changes the operating system's per-app volume of the audio sessions that
exist at the moment it turns (`audio::resolve`, `Engine::turn`), and nothing else.
Nothing stored the level a knob was set to. After a reboot every app opens a new
session at the system default, 100%. Windows does remember a per-app volume, but
by executable path, and apps such as Discord and Polaris for desktop install each
version under a new path, so after an update even the system's memory is gone.

## Fix

- Each knob remembers the level and mute it was last set to, with the target it
  was set for (`crates/polaris-stream100/src/remember.rs`, recorded by
  `Engine::feed` from what the knob shows once its changes apply).
- Every second the plugin calls `Controller.keep()`: a session that appeared
  since the last call (a reboot, an app restart, an app that started playing) and
  belongs to a knob's target is brought to that knob's level once
  (`Engine::restore`). Membership ignores the Calls rule that a Polaris call
  stands in for other call apps (`audio::members`), so a Discord open beside the
  Polaris desktop app is still brought down.
- A session already seen is never forced again, so a volume changed in the
  system mixer stays until the knob turns. The first call after the plugin starts
  sees every session as new: that is the restart this exists for, and it also
  means a plugin restart in the middle of a day brings that knob's apps back to
  its level once.
- A knob given another target forgets its level (`Remembered::retarget`) and
  starts from the live volume. The output knob is not remembered: the system
  keeps the device's own volume across a restart.
- The levels are stored in `<plugins>/packages/hercules-stream100/.state/knob-levels.json`
  (`levelsFileFor` in `main.cjs`), written to a temporary name and renamed over
  the file, at most once a second. An update keeps it (it prunes version folders
  only, never a dot-named entry) and uninstalling removes it. The worker cannot
  write the plugin's settings file (only the settings page can), so this needs no
  desktop update. A file that is too long, of another format version, or holds
  an out-of-range value is read knob by knob and never trusted.
- Plugin 0.1.32.

## Verified

- `cargo test -p polaris-stream100`: a new session gets the level and mute, a
  known session changed elsewhere is not re-forced, a restarted app (new session
  id) is, the stored file reads back, a damaged or foreign file is dropped knob by
  knob, the output is never remembered, a retarget forgets the level.
- `node --test clients/device-plugins/scripts/device-plugins.test.mjs`: the file
  path for an install on Windows and Linux, none for a checkout, and the plugin
  calling `remember` on start and `keep` every second, warning once on failure.

Not verified: a real controller, a reboot, or the Windows, PulseAudio and macOS
backends applying the restored level.

## If it happens again

Collect `knob-levels.json` from the folder above, the plugin's log lines (a
"could not give the apps their knob's level" warning), and the app's executable
name as the system mixer shows it, to check it falls in the knob's category.
