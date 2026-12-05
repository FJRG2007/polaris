# BUG-0306 - On the Stream 100, changing page shows the new page's volumes under the old page's names while the screen redraws

- Reported: 2026-12-04 (owner, plugin 0.1.36 + desktop 0.1.186, Windows: "when I change page the repaint glitches")
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not verified on a real device: no device on the development machine)
- Reopens: [BUG-0276](BUG-0276-stream100-whole-screen-redraws-on-every-detent.md) and [BUG-0082](BUG-0082-stream100-screen-blocky-on-redraw.md) (the whole-screen redraw)

## What was seen

Turning to the second page of knobs (0.1.36), the screen did not change cleanly: it
went through a broken mix before the new page settled.

## Cause

Two things, measured by driving the painter through the firmware model
(`tests/panel.rs`) from page 1 to page 2:

1. The page's palette went out with the first tile of the redraw. Volumes, bars and
   meters are palette slots (BUG-0276), so page 2's volumes and bars showed at once,
   under page 1's names, for the whole 1.3 s it takes the 32 tiles to draw the new
   names, buttons and page dots (`screen::Painter::apply`).
2. The names are pixels, and every tile spans the whole screen. A page switch changes
   pixels under every tile, tile 0 included, and the firmware fills an 8x4 block from
   each of tile 0's samples (`display::TILE_BLOCKS`; it also resets its mask of received
   tiles on tile 0, CataclysmX/New-Hera-lunx `docs/protocol/commands.md`). The whole
   screen is blocks until the finer tiles land: at worst 15,148 pixels on neither page
   on a plain look and 47,350 over a picture. BUG-0276 removed this from a knob turn,
   not from a page switch.

## Fix

1. Another page of knobs keeps the volumes, bars and meters the panel shows until its
   names, buttons and dots are drawn whole; only then does its own palette go out
   (`Painter::held`), with the carrier tile. A knob turned during the switch moves the
   held palette, so the page ends on the newest volume.
2. Not changed: a page switch is still a progressive redraw of the whole screen, as
   the panel draws any new picture. Avoiding it takes the firmware's own label and
   icon layers (`0x35`/`0x36`, two banks, the way Stream Control turns pages), which
   draw over the background with no tile. Their bank switching is not documented, and
   it cannot be tried without a device.

## Tests

- `crates/polaris-stream100/tests/panel.rs`:
  `a_page_switch_keeps_its_volumes_until_its_names_are_drawn` (fails with the 0.1.36
  painter), `a_page_switch_leaves_no_pixel_of_the_page_before`,
  `a_knob_turned_while_the_page_switches_ends_on_its_new_volume`, plain look and
  picture. PNGs under `target/panel-png/switch-*.png`.

## Not verified

Not verified on a real device. Cause 2 remains: during a switch the screen still shows
coarse blocks for about 1.3 s.

## If it happens again

A video of the panel while the page changes, the plugin version, and whether the look
has a background picture.
