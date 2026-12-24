# BUG-0298: Sliders showed no value, starting with the Stream 100's screen brightness

- **Area:** Design system
- **Status:** Fixed, watching
- **Reported:** 2026-12-04, by the owner
- **Fixed in:** this change

## What happened

"Screen brightness" on the Stream 100 plugin's page was a bar with nothing on
it: no way to tell 60% from 80% without counting pixels, and nothing changed
while dragging it. The other range settings on that page (volume per click,
speed-up, the stats delay, the preset volume) were the same, and so were a
handful of sliders elsewhere: the banner angle in Appearance, the zoom in the
image cropper, the color picker's hue, the volume slider on a call tile.

## Why

There was no shared slider. Each screen drew a raw `<input type="range">` and
decided for itself whether to print the value, in a header row, beside the
track, or not at all. The big drag-anywhere `ControlSlider` took the value only
as an optional screen-reader text, so a caller that passed no children (the
plugin page) drew an empty bar. Plugin manifests had no way to say what a range
counts, so even a page that wanted to print "80%" could not know the unit.

## Fix

- `Slider` in `@polaris/ui`: the native range input with its value inline, in
  a tabular label as wide as the widest value the range can hold, so the track
  never moves. `format` is required and is also the `aria-valuetext`.
- `ControlSlider` now requires `format` and draws the value inside the bar
  unless the caller draws its own children there, or passes
  `showValue={false}` where the same value already sits right beside it.
- `formatSliderValue` / `useSliderFormat`: percent, seconds, milliseconds,
  decibels, times, degrees and pixels, in the reader's locale (`Intl` supplies
  the words).
- A plugin's `range` setting takes an optional `unit` from that list; an
  unknown unit reads as none instead of refusing the manifest, and an older
  Polaris ignores the field. The Stream 100 sets it on every range (plugin
  0.1.35).
- Every slider in the dashboard and its apps moved to the shared components;
  `test/components/sliders-show-value.test.tsx` fails on any new raw range
  input or `role="slider"` outside an allowlist with reasons (the extension
  popup, which ships without the design system and shows the length in a box
  beside its slider; two circular or two-dimensional device controls; the
  ported office editors, which draw their values beside their own sliders).
