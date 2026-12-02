# BUG-0233: Tables in the floor editor would not stay where they were dragged

- Area: Hospitality; floor editor, live floor plan
- Status: Fixed
- Reported: 2026-12-01 (owner, a bar using it that day)

## Seen

"It won't let me move the tables where I want, I don't know why, and then in
normal use they look fine." A table dragged next to another jumped somewhere
else when let go; the service screen drew the same room differently from the
editor.

## Cause

- On release the editor moved the table to the nearest spot where its
  footprint (table, chairs, selection ring, plus a 0.25 gap) met no other
  (`freeSpot`). Any table placed with its chairs near another's slid away, with
  nothing on screen saying why.
- The drawing's size came from the tables every render (`planBounds` + 2), so
  dragging past the furthest table grew the floor and rescaled the whole
  drawing under the finger; the pointer was mapped through the moving scale.
- Dragging the empty floor did nothing with a finger (`touch-none`), so a
  zoomed editor could not be scrolled on a tablet.
- The live plan spread tables apart and also stretched the room along one axis
  to fill the screen (BUG-0119), so it never matched the editor's arrangement.

## Changed

- `src/model/floor-layout.ts`: `freeSpot` only moves a table that stands on
  another table (tops overlap); `editorBox` gives the editor a floor that only
  grows; `pointerUnits` maps the pointer with the drawing's one scale;
  `dragTo` snaps to half a unit and keeps the table on the floor. The live
  plan no longer stretches: a plan apart as saved draws exactly as saved, and
  one whose chairs meet is spaced out by one factor, keeping its shape
  (BUG-0119's "no two footprints meet" still holds).
- `src/screens/floor-plan.tsx` (`FloorEditor`): the floor is fixed while a
  table is dragged and grows after it is let go; dragging the empty floor
  scrolls it with a finger or a mouse.

## Verified

- `test/hospitality/screens/floor-editor.test.tsx`: a table dropped one unit
  under another (chairs meeting) is saved exactly there; one dropped on another
  table slides clear. Both failed on the previous code.
- `test/hospitality/model/floor-layout.test.ts`: editor floor only grows,
  pointer mapping, clamping, the live plan keeps a roomy plan's positions on
  every screen and spreads the starter room by one factor.
- Not exercised on a real tablet or with a real finger; jsdom has no layout.

## If it happens again

The room's saved tables, the screen size, the zoom, and whether the table was
dragged with a finger, a pen or a mouse.
