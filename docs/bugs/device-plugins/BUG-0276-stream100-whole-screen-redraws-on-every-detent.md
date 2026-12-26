# BUG-0276 - Turning a Stream 100 knob redraws the whole screen, the bar look changes nothing, names are cut and dark lines cross the screen

- Reported: 2026-12-03 (owner, plugin 0.1.30; "works terribly")
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (reopened 2026-12-26 for the lines, see the last section; not seen on the device)

## What was seen

1. Turning a knob, or changing any value, repainted the whole screen in a strange
   way instead of only the volume that changed.
2. Changing how the bars look in the settings (level meters, bar fill, bar color)
   changed nothing on the device.
3. Knob and action names were cut off.
4. Black lines appeared in the middle of the screen.

## Cause

1. The panel takes a page as 32 interlaced tiles, and every tile spans the whole
   screen: tile 0 carries one sample per 8x4 cell and the firmware fills the whole
   cell from it (`display::TILE_BLOCKS`, the official SDK's table). A new volume
   changes pixels at every offset of the figure and the bar, so it needs tile 0
   again, and tile 0 turns every label, figure and icon on the screen into 8x4
   blocks until the other 31 tiles have gone out again, 1.3 s later. BUG-0082 only
   stopped tile 0 going out on every detent; each pass still did it. Driving the
   painter through a model of the firmware (`tests/panel.rs`) with a 12-detent
   turn: 64 tiles sent, up to 12,874 pixels showing neither the old page nor the
   new one at once (the labels, figures and action names as blocks with dark rows
   through them, `target/panel-png/turn-solid-1-worst-moment.png`), and the panel
   settled 2.2 s after the last detent.
2. `meterStyle` was read into the look (`plugin::look_from_plugin`) but nothing on
   the device drew it: the meters existed only on the plugin's page. A gradient bar
   only differs from a solid one near the top, so at an ordinary volume it looked
   the same too.
3. Names were cut by a count of characters (9 for a knob, 12 for an action) with no
   measure of how wide they draw, so a wide name at the large size ran out of its
   column and a narrow one was cut early.
4. The dark rows in the middle of the screen are the coarse tiles' blocks of the
   (near-black) background crossing the text while a pass redraws it (cause 1).
   Every finished page through the firmware model is pixel-exact with no dark row
   or column at any tile seam, in the default and a light look.

## Fix

1. Everything a knob changes is a palette slot, not a pixel
   (`theme::Theme::animated_from`): each bar is drawn once as bands of rows, one
   slot per band, and each volume figure as seven-segment digits, one slot per
   segment. A new volume, mute or level recolors those slots with one palette
   message (`screen::animate`); no tile goes out, and the palette lands whole, so
   the panel never shows half of a change. The painter keeps the drawing and only
   works out the palette when nothing but volumes, mutes or levels changed
   (`Painter::apply`), and remembers the next owed tile instead of comparing every
   sample of every tile on each call (`next_cache`).
2. The chosen level meter is drawn beside each bar on the device (bar, segments,
   peak with its held line, or none), fed 25 times a second from the same peak
   meters the page uses (`Controller.meterJson`, `Engine::set_meter`); it moves
   the palette only. Nothing is read while the meter is off, the screen is off, or
   no device is connected and nobody watches the page.
3. Names are measured: drawn smaller down to 70% of their size, then cut with an
   ellipsis to fit their room (`screen::fit_width`), for the knob names, the action
   names and every centered line of the other pages.
4. Follows from 1: a turn sends no tile.

Also: an open Hercules SDK session now looks for Stream Control once a second and
lets the device go when it starts (`native::sdk::STREAM_CONTROL_EVERY`), so the
"Use in Polaris" offer appears instead of both programs acting on every knob.

## Measured (tests, no device)

| | Before | After |
| --- | --- | --- |
| Tiles sent by a 12-detent turn | 64 | 0 |
| Palette messages for it | 0 | 9 |
| Most wrong pixels at one moment | 12,874 | 0 |
| Last detent to the panel showing it | 2.2 s | under 40 ms |
| Work per detent on the display thread (release) | a whole page drawn, 1.35 ms, plus the owed-tile scans | 6.5 us (530 us before the scan was remembered) |

## Tests

- `crates/polaris-stream100/tests/panel.rs`: a turn through the firmware model,
  pages superseding each other, seams, every meter and bar fill drawing another
  page, levels through the palette alone, long names inside their column; each
  writes PNGs under `target/panel-png/`.
- `crates/polaris-stream100/tests/screen.rs`: a new volume sends no tile, a long
  turn sends no tile and settles under both firmware models.
- `crates/polaris-stream100/src/engine.rs`: the meter's held peak.
- `clients/desktop/test/main/plugins/hercules-stream100.test.ts`: the meter is
  read for the device, sent to the page only while it is watched, and not at all
  with the meter off.

## Not verified

Nothing was run on a Stream 100. The fix rests on one thing no capture shows: that
a palette message on its own recolors what the panel already holds. The official
software only ever sends the palette with tile 0, and Polaris' own look change
sends it with the first tile of a redraw. If the device does not repaint on a
palette alone, the figures and bars stop following a turn; that is what to check
first on a device. If dark lines remain once nothing redraws, they are the
firmware's own layers (VU meters, `0x40` markers) over the custom background, which
Polaris does not set.

## If it happens again

Collect a photo or video of the panel during a turn, the plugin version, and
whether the Hercules driver or Polaris' driver is bound.

## 2026-12-26: lines still on the screen (plugin 0.1.49)

The owner still saw black lines. BUG-0393 and BUG-0400 had only recolored the
firmware's separators and laid the page out around the line at `y = 208`,
because what the action-zone styles draw had not been read.

Cause, read from the firmware itself (1.42, renderer at `0x0800c5f0`): Polaris
asked for action-zone style 0, which is a whole frame: the line across at
`y = 208`, one-pixel borders down both screen edges, three dividers, a bottom
border and black rounded corners. The preview carried only the line across and
the dividers, so the rest showed on the device alone. Over a picture the line's
average tone stands out as a dark line.

Fix (plugin 0.1.50): style 1 (`display::ACTION_ZONE_STYLE`), the only one that
keeps the host's background and draws no line across: three short marks at
`x = 120, 240, 360`, `y = 223..256`. The frame carries exactly those pixels.
Styles table: `docs/devices/hercules-stream100.md`.

Test: `crates/polaris-stream100/tests/screen.rs`,
`the_configuration_asks_for_the_style_that_draws_no_line_across` (exact
configuration bytes in the first transfer, and the pixels the firmware paints
for them against the ones the frame carries).

Not verified on a device. If a line is still there, a photo is needed to place
it: the panel also has the firmware's own meter, icon and label layers, which
Stream Control may leave set until the controller is unplugged, and an
isochronous write that fails is not retried.
