# BUG-0302 - A Stream 100 knob's level is undone when Hercules Stream Control runs beside it

- Reported: 2026-12-04 (owner, plugin 0.1.33, Polaris for desktop 0.1.186)
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not exercised on a real Stream 100: no device on the
  development machine)
- Recurrence of [BUG-0285](BUG-0285-stream100-knob-level-lost-after-restart.md):
  same symptom, a cause the BUG-0285 fix left open.

## What was seen

The Calls knob was set to about 6%. Polaris for desktop updated itself to
0.1.186 and restarted, and afterwards the call apps played at 100% again.

## Cause

Collected from the owner's machine:

- The plugin remembered the level: `knob-levels.json` held the Calls knob at
  volume 6, not muted, so the BUG-0285 store worked.
- Hercules Stream Control (`Stream-control.exe`) was running at the same time,
  with the device on Polaris' own driver. Its settings file keeps per-app
  volumes it puts back on apps: Discord and Slack at 0.0599, the `Polaris`
  item at 1.0. The Polaris desktop app is a Calls app.

The BUG-0285 fix gave a new session its knob's level **once**, on the first
`keep()` after it appeared, and never forced a session it had already seen, so
that a change made in the system mixer stays. When the desktop app restarted
(new executable path after the update, so a new audio session), the plugin
brought that session to 6%, and Stream Control then put its own stored 100% on
the same "Polaris" session. The plugin saw a known session and left it. Which
of the two came second decided the volume.

Because Polaris' session is in the Calls category and a Polaris session makes
the Calls knob move only Polaris (`audio::resolve`), the knob then also showed
100%.

Other paths checked and ruled out: the desktop app never sets its own session
volume (a call's volume is applied to the media element, not to the system's
per-app volume), and `Engine::feed` records a level only from a knob turn or
press, never from `keep()`.

Separately, the desktop app's watch for the vendor program
(`clients/desktop/src/main/plugins/collision.ts`) only reported Stream Control
while it could hold the device (Hercules' driver). With Polaris' driver on it
the page said nothing, although Stream Control was still resetting volumes.

## Fix

- A session of a remembered knob is held at the knob's level for
  `SETTLE_MS` (30 s) after it appears: on every `keep()` in that window,
  whatever moved its volume or mute off the level (Stream Control, a call app
  setting its own volume as it opens) is undone
  (`Remembered::restore`, `crates/polaris-stream100/src/remember.rs`). After
  the window the session is left alone, so a change in the system mixer still
  stays until the knob turns. Sessions that go away stop settling; the set is
  bounded like the seen set.
- `keep()` times the window with a monotonic clock started with the controller
  (`crates/polaris-stream100-node/src/lib.rs`); `Engine::restore` takes it.
- Prior art: this is the shape of Windows' own per-app volume memory and of
  mixers such as deej: the stored value is applied as a session starts, then
  the session is the person's.
- The desktop app now also reports Stream Control while it runs beside
  Polaris' driver, and the plugin page offers "Close Hercules Stream Control"
  with the reason (it resets app volumes, undoing the knobs) and asks before
  closing it (`closeVendorAction`, `CLOSE_VENDOR_ACTION`; `plugins-view.tsx`).
  This reaches an install with the next desktop release.
- Plugin 0.1.37.

## Verified

- `cargo test -p polaris-stream100`: a new session put back to 100% by another
  program within the window is brought down again, a mute flipped in the window
  is undone, a change after the window stays, a session that goes away stops
  settling, a session of no remembered knob is never held, and the BUG-0285
  cases still pass.
- `cargo check -p polaris-stream100-node`.
- `node --test` over `clients/device-plugins/scripts`.
- Desktop `collision.test.ts`: the program beside Polaris' driver is reported
  and cleared, the action passes the snapshot schema (run in CI).

Not verified: a real controller, Stream Control's own timing (if it puts its
volume back later than 30 s after a session starts, the knob loses again; the
page's notice is the answer then), and the Windows backend applying it.

## If it happens again

Collect `knob-levels.json`, whether `Stream-control.exe` was running, Stream
Control's per-app volume entries for the app, and roughly how long after the app
started the volume jumped back. A jump later than 30 s means the window is too
short for that program.
