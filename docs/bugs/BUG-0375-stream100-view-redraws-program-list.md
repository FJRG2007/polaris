# BUG-0375: The Stream 100 settings page kept redrawing its program list

- Area: Device plugins (Hercules Stream 100)
- Status: Fixed, watching
- Reported: 2026-12-10
- Where: `clients/device-plugins/hercules-stream100/any/view/view.js`,
  `clients/device-plugins/hercules-stream100/any/main.cjs`

## What happened

The Stream 100's page in Polaris kept repainting: the program chips flickered
every few seconds, most visibly when moving between the plugin's screens, and
a program being dragged onto a knob or category could be replaced under the
pointer before it was dropped.

## Cause

The view asks the app for the running programs every 2.5 s and rebuilt the
whole program panel (every chip, every zone) and re-sent its height on each
answer, whether or not anything had changed. The driver line did the same
after every settings message: it redrew the whole view even when the driver's
state was the one already shown.

Alongside it, `holdsOwnAction` in `main.cjs` only looked at `button1..4`, so a
custom or launcher action on a later page (`button1@2`) or on a knob press
never had its name refreshed on the device's screen.

## Fix

- The program list and the driver state are compared with what is shown and
  drawn only when they differ; a list that changes mid-drag waits for the drop.
- The view sends its height only when it changed.
- `holdsOwnAction` checks every button and knob press on every page.

## Not covered

The device's own screen repaints coarse-to-fine (about 1.3 s) on a page
change by design of its protocol (`crates/polaris-stream100/src/screen.rs`,
`TILE_EVERY`); that was examined and is not a loop. If the flicker the owner
sees is on the device rather than the page, this record is to be reopened.

## Regression tests

- `clients/desktop/test/main/plugins/hercules-view-redraw.test.ts`: the view
  under a fake DOM is not rebuilt across five unchanged answers, and is
  rebuilt when a program starts playing (fails before the fix).
- `clients/desktop/test/main/plugins/hercules-stream100.test.ts`: later-page
  buttons and knob presses count for action names.
