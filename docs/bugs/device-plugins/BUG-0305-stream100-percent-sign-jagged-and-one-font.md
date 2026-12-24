# BUG-0305 - On the Stream 100, the volume's percent sign looks pixelated, and the screen's font cannot be changed

- Reported: 2026-12-04 (owner, plugin 0.1.36 + desktop 0.1.186, Windows: "the percentage text looks pixelated - maybe the font, which should be customizable")
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not verified on a real device: no device on the development machine)
- Reopens: [BUG-0276](BUG-0276-stream100-whole-screen-redraws-on-every-detent.md) (the seven-segment figure it introduced)

## What was seen

The volume figure (`45%`) looked pixelated next to the knob names, which are smooth.
The screen's letters were always Roboto Medium, with no setting for another font.

## Cause

Since BUG-0276 (0.1.31) the figure is not text: it is seven-segment digits and a percent
sign built from rectangles, every part one palette slot in one flat color, so a turn
only recolors the palette. A slot cannot hold the in-between shades that smooth an edge,
so nothing in the figure was antialiased. The digits' segments are straight rectangles
on whole pixels and have no edge to smooth, but the percent sign's slash was a staircase
of 3x4 blocks (`screen::figure_parts`), and that is what read as pixelated. The text
was not scaled up, not JPEG-compressed and not in the wrong pixel format: the panel
takes 480x272 indexed pixels at its own size, and every other line is drawn from the
font's outlines with smooth edges.

The digits themselves cannot be drawn from a font while a turn is to cost no tile: a
font digit changes different pixels for every value, which takes a redraw of all 32
tiles, and the first one turns the whole screen into 8x4 blocks (BUG-0276). With 256
palette colors there is no room for a slot per shade of every segment.

## Fix

- The percent sign is drawn from the font, smooth, in the dim text color, and is a
  little shorter than the digits, as a unit beside a number is. It never changes, so it
  needs no slot (`screen::figure`).
- The hundreds' 1 takes one slot instead of two (its segments are only lit together),
  so each knob's figure takes 15 slots instead of 17 and the bars get the rest.
- A Screen font setting (`screenFont`) in the plugin's Screen group, for every word on
  the screen (knob names, button names, the percent sign, the other pages): Roboto
  (the default, what 0.1.36 drew), Atkinson Hyperlegible, Bebas Neue and Share Tech
  Mono. All four are bundled unmodified under the SIL Open Font License 1.1
  (`crates/polaris-stream100/assets/*-LICENSE.txt`). A look saved before the setting
  keeps Roboto. The size stays the Knob name size setting.

## Tests

- `crates/polaris-stream100/src/screen.rs`:
  `the_percent_sign_has_smooth_edges_in_every_font` (in-between shades in the sign's
  box, every font), `every_font_draws_its_own_page_and_has_the_letters_the_screen_uses`
  (A-Z, 0-9, % and the Spanish accents in each font),
  `a_font_is_read_from_the_settings_and_falls_back_to_roboto`.
- `crates/polaris-stream100/tests/integration.rs`: the published manifest is the
  crate's own, with the new setting.

## Not verified

Not verified on a real device. The digits stay seven-segment for the reason above.

## If it happens again

A close photo of the panel, the font and the knob name size chosen.
