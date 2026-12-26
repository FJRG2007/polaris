# BUG-0490: The Stream 100 still showed a line across the screen after BUG-0393 and BUG-0400

- Area: Device plugins, Hercules Stream 100
- Status: Fixed, not yet seen on the owner's controller (owner says lines remain; a photo was asked for)
- Reported: 2026-12-26, by the owner, again
- Where: `crates/polaris-stream100/src/screen.rs`

## What happened

A dark line still crossed the controller's screen, with lines at its edges and
between the knobs, after two earlier fixes.

## Cause (read from the controller's firmware 1.42; 1.38 holds the same code)

Polaris asked for action-zone style 0 in the `0x38` screen configuration. The
firmware draws that style as a whole frame over the page: a line across at
`y = 208`, both edges, three dividers and a bottom border. BUG-0393 and BUG-0400
changed what Polaris drew, not what the firmware drew on top.

## Fix

Style 1: three short marks at `x = 120, 240, 360`, `y = 223..256`, the only style
that keeps the host's background and draws no line across. The frames carry the
same pixels, so the preview matches. Device plugin 0.1.50; no desktop release.
Shipped in #1952.

## Tests

The exact configuration bytes in the first transfer, and the pixels the firmware
paints for them against the ones the frame carries.

## Not verified

Not run on a Stream 100. On 2026-12-26 the owner said lines are still there; it is
not yet known whether their controller already had plugin 0.1.50.

## If it happens again

Confirm the plugin version on the controller first. Then compare a photo of the
screen with the firmware's styles: a mark at `x = 120/240/360` is style 1, a full
frame is still style 0.
