# BUG-0304 - On the Stream 100, a ghost "188" shows around the volume over a background picture

- Reported: 2026-12-04 (owner, plugin 0.1.36 + desktop 0.1.186, Windows: "the screen drawing bug still happens")
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not verified on a real device: no device on the development machine)
- Reopens: [BUG-0290](BUG-0290-stream100-volume-frozen-in-a-box-on-the-device.md) (item 1, the box behind the volume)

## What was seen

The drawing around the volume figures was still wrong after BUG-0290's fix. On a look
with a background picture (the owner's), the number sat on patches of flat color in the
shape of every segment, lit or not: a faint `188` around each volume, as if the box of
BUG-0290 had been cut into segments.

## Cause

A volume figure is seven-segment digits, one palette slot per segment, so a knob turn
recolors the slots and never redraws a tile (BUG-0276). An unlit segment can show only
one color. BUG-0290 gave it the picture's exact average under the segment
(`screen::unlit_colors`), but the picture around the segment is not drawn in its exact
colors: every pixel is put through the 256-color palette, so it shows the nearest
palette color. On a busy picture the exact average and the quantized surroundings
differ, and every unlit segment shows as a patch. BUG-0290's own note said "on a busy
picture an unlit segment can still show as a faint flat patch".

Measured on a striped test picture: 1,152 of 1,344 unlit segment pixels differed from
the picture around them by more than 24 in a channel.

## Fix

- An unlit segment takes the palette color the page is actually drawn in under most of
  it (`screen::unlit_colors`), not an average nobody sees.
- Over a picture, the patch right behind each figure is the picture blurred, fading
  into the sharp picture over 12 pixels (`screen::base`, worked out once per look). The
  picture barely changes across a segment there, so one color matches what is around
  it. There is no box and no plate: it is the picture, softened.

## Tests

- `crates/polaris-stream100/src/screen.rs`:
  `unlit_segments_over_a_picture_are_the_color_around_them` (a striped and a soft
  picture; fails with the 0.1.36 code: 1,152 of 1,344 pixels stand out).
- `crates/polaris-stream100/tests/panel.rs`: the BUG-0290 tests still pass
  (no plate color, the figure follows a turn with no tile drawn).

## Not verified

Not verified on a real device. On a picture that is busy at a fine scale (a hard
checkerboard, for one), the blurred patch behind the figure reads as a soft gray area:
a blur of strong contrast is gray. A photo or wallpaper keeps its colors.

## If it happens again

A photo of the panel with the volume showing, and the background picture used.
