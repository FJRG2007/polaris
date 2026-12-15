# BUG-0399 - On the Stream 100, a dashed dark line still crosses the screen

- Reported: 2026-12-15 (owner, after BUG-0393's fix in plugin 0.1.46)
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not seen on the device: the fix was not run on a Stream 100)
- Where: `crates/polaris-stream100/src/screen.rs` (`render`, `page_separator`, `mixer_page`, `page_mark`)

## What was seen

On the controller, a dark line made of separate dashes across the screen. The
preview of the screen in Polaris showed no line.

## Cause

The line is the firmware's own separator (BUG-0393): a line across at
`y = 208` and lines down at `x = 120, 240, 360` under it, drawn over whatever
the host sends, in the screen configuration's action-zone color. BUG-0393 gave
it the background's color, which hides it over background only. The knobs
page drew its volume bars (`y = 104..252`) and meters straight through that
row, and the firmware's line cut each of them: on a dark look, a dark dash
across every bar and meter, which reads as a dashed line across the screen.
0.1.45 drew the same line in black, which over the default dark background showed mostly where it crossed the bars.

The preview never showed it because it is Polaris' own image
(`screen::latest_png`), which had no line in it.

## Fix

- The knobs page is laid out around the firmware's lines: the bars and meters
  end above `y = 206`, the buttons' names sit in the cells under the line
  (`y = 212`), and an odd number of page dots moves half a step so the middle
  line falls in a gap. On a plain look nothing but background lies under the
  lines, so the background-colored line cannot be seen.
- Every frame carries the lines itself, in the palette color nearest the
  separator color, and that exact color is what the configuration sends
  (`screen::page_separator`). The preview is drawn from the frame, so it shows
  what the panel shows on every page, the pages laid out before the lines
  (call, now playing, idle, lock) included.
- The live meters the web preview lays over the frame follow the shorter bars
  (`plugin-look.tsx`).

## Not known

Which action-zone style (0-5) draws no separators at all has not been read
from the firmware. Over a background picture, and where the call, now playing
and idle pages put text under the lines, the line is still drawn there, now
in the preview too.

## Verification

- `crates/polaris-stream100/tests/screen.rs`:
  `the_panel_shows_exactly_the_preview_on_every_page` (the frame with the
  firmware's lines drawn over it equals the frame, for every page on a plain,
  light and picture look) and
  `nothing_on_the_knobs_page_crosses_the_firmware_lines`.
- Reaches a device with plugin 0.1.47 through the plugin catalog (automatic
  plugin update); no Desktop release is needed.
- Not run on a Stream 100.
