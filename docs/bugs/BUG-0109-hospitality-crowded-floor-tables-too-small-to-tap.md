# BUG-0109: A crowded floor plan draws its tables too small to tap on a handheld

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

A terrace of 60 tables on a 360 px wide handheld drew every table at 19-32 px
wide, well under a thumb, so a waiter tapped the neighbor table. The plan was
always scaled to fit the whole room on screen, however many tables it had.

## Cause

`FloorPlan` (`dashboard/apps/hospitality/src/screens/floor-plan.tsx`) drew the
SVG at `width: 100%; height: 100%` with `preserveAspectRatio="meet"`: the room
always fit, so the table size fell with the table count.

## Changed

- `planScale` in `model/floor.ts`: pixels per grid unit = the fit to the space,
  but never below `TABLE_MIN_PX` (48 px) for the smallest table; zoom multiplies it.
- `FloorPlan` measures its frame with a `ResizeObserver` and draws the SVG at that
  scale; a room bigger than the screen scrolls inside its frame instead of shrinking.

## Verified

- `test/hospitality/model/floor.test.ts` (`planScale`): 60 tables in 330x290 stay
  >= 48 px and overflow; a small room still fits; zoom multiplies.
- Headless Chromium (playwright-core, muted) render of the real screen with fixture
  data at 360x740 and 1280x800: no table under 44 px (was 19x32 / 43x70).

## Not verified

A real handheld's scroll feel with a running server.
