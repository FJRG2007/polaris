# BUG-0160: The desktop voice widget showed up in the Windows taskbar

- Area: Desktop app, voice widget
- Status: Fixed
- Reported: 2026-11-30 (owner: "Voice - Polaris" appears as a window in the taskbar; Discord's overlay never does)

## Seen

While in a call, the voice widget's layer showed up in the Windows taskbar as
its own "Voice - Polaris" window.

## Cause

The layer is created with `skipTaskbar: true`, but unlocking it calls
`setFocusable(true)` so it can be dragged. On Windows, Electron's
`NativeWindowViews::SetFocusable` also calls `SetSkipTaskbar(!focusable)`
(`shell/browser/native_window_views.cc`), so the first unlock put the window in
the taskbar, and it stayed there.

## Changed

- `setLock()` in `clients/desktop/src/main/voice-widget.ts` sets
  `skipTaskbar` back to true after every `setFocusable`, locked or unlocked.
- Regression test: `clients/desktop/test/main/voice-widget-lock.test.ts`
  (fails without the reset).
- No other window in the desktop app calls `setFocusable`.

## Not verified

On a real Windows desktop (no GUI is launched on the development machine).
