# BUG-0464: Camera pan and tilt failed, lagged, stopped and zoomed

- Area: Places, cameras
- Status: Fixed, watching
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/places/src/screens/ptz-pad.tsx`,
  `dashboard/apps/places/src/lib/ptz.ts`,
  `dashboard/packages/ui/src/lib/use-zoom-pan.ts`

## Seen

- A Tapo C200 did not move at all. No successful move of it was ever audited.
- A C210 moved with lag, stopped while the arrow was held, and trying to move
  it zoomed the picture. Worse on a phone.

## Cause

- The C200 was only ever moved with ONVIF `ContinuousMove`, although the same
  sign-in Polaris uses for its privacy mode can drive its motor. The exact ONVIF
  refusal was not captured; owners of this model report that call not working.
- Moves and stops were server actions, which the browser runs one at a time, so
  a stop waited for the move before it.
- The arrow stopped the camera on `pointerleave`, so a finger drifting off a
  28 px button stopped it, as did a long press opening the context menu.
- The pad sat inside the zoomable frame: two quick taps were a double-tap zoom.

## Changed

- A joystick with pointer capture: hold to move (eight directions), tap for a
  step, stop on release, cancel, blur and hidden page. Nothing on it reaches
  the picture, and the camera viewer no longer zooms on a double press.
- Moves go to their own route, repeated every second while held; the camera's
  own stop timer is 5 s. A move arriving after its stop is dropped.
- A C200 is stepped over the Tapo local API (`motorMove`, as pytapo does), other
  Tapos over ONVIF, each falling back to the other.
- On a phone the pad is under the video.

Not exercised on a real camera.
