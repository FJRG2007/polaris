# BUG-0240: The room a venue starts with could not be renamed

- Area: Hospitality; floor editor
- Status: Fixed
- Reported: 2026-12-01 (owner, a bar using it that day)

## Seen

"It won't let me edit the name of the default initial room." In Edit floor the
room name field took the new name, but Save stayed grayed out, so the name was
never stored.

## Cause

The first-run room (`seedFloor` in `src/lib/catalog.ts`) puts eight 2 x 2
tables three units apart, with four or six chairs each. The editor counted two
tables as overlapping when their footprints - table, chairs and selection ring,
plus a 0.25 gap - came close (`collisions(tables, FOOTPRINT_GAP)`), and held
Save while any did. The chairs of the two starter rows meet, so the starter room
was "overlapping" from the first minute and nothing in it, its name included,
could be saved. The server (`saveFloor`, `floorInput`) accepted a new name all
along.

## Changed

- `src/model/floor-layout.ts`: `overlaps()` reports tables standing on each
  other (their tops overlap); tops that touch and chairs that meet are allowed.
- `src/screens/floor-plan.tsx` (`FloorEditor`): Save is held only by tables on
  top of each other or an empty name, and says which in the status line; the
  name is sent trimmed.
- `messages/*/hospitality.json`: `floor.roomNameRequired` (en-US, es-ES).

## Verified

- `test/hospitality/screens/floor-editor.test.tsx`: the starter room renders
  with Save enabled and saves "Terraza"; an empty name holds Save with the
  reason. Both failed on the previous code.
- `test/hospitality/model/floor-layout.test.ts`: the starter room has no
  overlaps.
- Not exercised on a real tablet.

## If it happens again

The room's tables as saved (x, y, width, height, seats) and the status line
under the editor's toolbar.
