# BUG-0393 - On the Stream 100, black dividing lines cross every page, the lock page too

- Reported: 2026-12-14 (owner, plugin 0.1.45)
- Area: Device plugins - Hercules Stream 100
- Status: Fixed, watching (not seen on the device: the fix was not run on a Stream 100)

## What was seen

Black dividing lines on the controller's screen, over every page Polaris draws,
including the lock page.

## Cause

The lines are not in Polaris' drawing: the lock page is one picture
(`screen::render`), and the preview in Polaris for desktop shows no lines. The
firmware composes its own layers over the host's background, and one of them is
the action zone's separators: a line across at `y = 208` and lines down at
`x = 120, 240, 360` from there to the bottom, in the action-zone color of the
`0x38` screen configuration (CataclysmX/New-Hera-lunx,
`docs/app/firmware-officiel.md`, read from firmware 1.42). Polaris sent that
configuration with every color at zero (`display::CUSTOM_BACKGROUND`), so the
firmware drew them black, on top of whatever page was up.

## Fix

The configuration's action-zone color is now what Polaris' pages are drawn on
under those lines, averaged (`screen::separator_color`, `display::screen_configuration`).
On a plain background, and on the lock page with the Polaris mark, the lines are
the background's own color and cannot be seen; over a background picture they
take the picture's average tone instead of black. A new look sends the
configuration again with its palette, on the first tile of its redraw.

## Not known

Which action-zone style (0-5) draws no separators at all has not been read from
the firmware, so style 0 stays. Over a busy picture the lines can still show
faintly in its average tone; a style without them would remove that.

## Verification

- `crates/polaris-stream100/tests/screen.rs`:
  `the_firmware_separators_take_the_background_color_not_black`,
  `another_look_sends_its_separator_color_with_its_palette`, and the first-page
  set-up test, which now expects the colored configuration.
- Not run on a Stream 100.
