# BUG-0290 - On the Stream 100, the volume sits in a box and does not move when a knob turns

- Reported: 2026-12-04 (owner, plugin 0.1.31, right after it was published)
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not seen on the device: the fix was not run on a Stream 100)
- Follows: [BUG-0276](BUG-0276-stream100-whole-screen-redraws-on-every-detent.md)

## What was seen

1. The volume figures on the device's screen sat in a gray box.
2. Turning a knob changed nothing on the device's screen, while the preview of
   the device in Polaris for desktop followed the turn.

## Cause

1. BUG-0276's figure (0.1.31) drew a plate of the look's background color behind
   each volume figure whenever the look has a background picture, so the unlit
   segments would not show as patches on the picture. The owner's look has a
   picture and no background color, so each figure sat on a box of the default
   background, `#101216`, in the middle of the picture. The preview showed it too:
   it draws the same page.
2. Since BUG-0276 a volume, mute or level is a palette change, and with nothing
   else to draw the palette went out alone, in a message with no tile. The panel
   does not show a palette sent that way: the official software only ever sends
   the palette in the same message as a tile (CataclysmX/New-Hera-lunx,
   `docs/protocol/commands.md`), and the turn's palettes never reached the
   screen. BUG-0276 named this as the one thing no capture showed and the first
   thing to check on a device. The preview draws from the page itself, not from
   what was sent, so it kept up. Whether the firmware holds the palette until a
   tile triggers a reload or a recomposition is not known; it is the same fix
   either way.

## Fix

1. No plate. A figure is drawn on whatever is under it, as the rest of the page
   is. An unlit segment takes the background color, or over a picture the
   picture's average under that segment (`screen::unlit_colors`), worked out from
   the figure's own geometry (`screen::figure_parts`, the one place the segments
   are laid out). A palette slot holds one color, so on a busy picture an unlit
   segment can still show as a faint flat patch; there is no box.
2. A palette never goes out alone. With no tile owed it rides the last tile
   (`screen::CARRIER_TILE`), sent again with the samples the panel already holds.
   That tile is the finest: one pixel per sample and no block
   ([`display::TILE_BLOCKS`]), so sending it again changes no pixel whether the
   firmware fills blocks again or not, and no coarse tile goes out, so the
   whole-screen blocks of BUG-0276 do not come back. A turn now sends, per
   palette, one 4 KB tile at the official software's own pace (one every 40 ms).

## Tests

- `crates/polaris-stream100/tests/panel.rs`: the firmware model now holds a
  palette back until a tile arrives. With 0.1.31's painter five of its tests fail
  (a turn never ends on the new volume, levels never show, a figure over a
  picture sits on the plate's color); with the fix they pass:
  `a_palette_alone_is_not_what_the_panel_shows`,
  `a_volume_over_a_picture_sits_on_the_picture_with_no_box_behind_it`,
  `a_turn_over_a_picture_ends_on_the_new_volume_with_no_tile_drawn` (the owner's
  look: a picture and the peak meter), and the turns, levels and superseding pages
  already there, which now also assert that no tile but the carrier goes out.
- `crates/polaris-stream100/tests/screen.rs`: the palette and the carrier tile
  travel in one message, and the carrier's samples are the new page's.
- PNGs under `target/panel-png/`: `picture-figures.png`,
  `palette-alone-figures.png` (what 0.1.31 left on the panel after a turn),
  `palette-carried-figures.png`, `turn-picture-*.png`.

## Not verified

Nothing was run on a Stream 100. The fix rests on the panel taking a palette up
when it comes with a tile, as the official software sends it. If a turn still
does not move the figure on the device, the firmware converts each tile's
indices to colors as it arrives, and a palette change can only show through
every tile again; then the figures and bars have to be drawn as pixels and
redrawn tile by tile, which brings back the blocks of BUG-0276 for each change.

## If it happens again

A photo or video of the panel during a turn, the plugin version, and whether the
look has a background picture.
