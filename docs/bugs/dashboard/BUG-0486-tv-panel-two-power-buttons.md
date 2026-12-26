# BUG-0486: A TV's panel had two power buttons and named the screensaver by its package

- Area: Places
- Status: Fixed, watching
- Reported: 2026-12-26, by the owner: two power buttons on the TV panel, and "Now playing Com.google.android.apps.tv.dreamx"
- Where: `dashboard/apps/places/src/screens/devices/`

## What happened

The TV's panel showed the on/off switch and, right under it, the remote's power
key: two buttons for one thing. An Android TV showing its screensaver read "Now
playing Com.google.android.apps.tv.dreamx".

## Cause

The panel drew both the device switch and the remote's keys, and the open app was
shown as its raw package name.

## Fix

The panel keeps the remote's power key only; list rows keep the switch. The open
app reads Screensaver, Home screen or Settings, or a name taken from its package.
Shipped in #1941.

## Not verified

Not seen on the owner's TV yet.
