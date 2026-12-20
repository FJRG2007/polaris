# BUG-0119: Floor-plan tables and their chairs drawn on top of each other

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29 (owner; confirmed on a 1280x800 render)

## Seen

On the live floor plan the chairs of one row of tables touched or covered the
chairs of the next row (tables 1-6, 3-8, 7-12), "0 min - Ana María" spilled
outside a round table, and half the screen's width stayed empty. Fit did not
help: it fitted the bare tables, not what is drawn around them.

## Cause

- The plan was laid out and fitted from the table tops alone. Chairs sit
  0.35 units outside the edge with a 0.28 radius, so two 2-unit tables saved
  3 units apart (1 unit of floor between them) overlap by their chairs.
- Nothing checked stored positions against each other, so a plan saved on an
  older layout or with chairs added later drew collisions.
- Label rows were placed at fixed offsets and cut by a character count, with
  no idea of a round table's narrower chord.
- The plan kept the saved plan's shape, so a narrow room on a wide screen left
  half of it empty.

## Changed

- `model/floor-layout.ts` (new): `footprint()` (table + chairs + selection
  ring), `spreadTables()` spreads positions apart just enough that no two
  footprints meet (deterministic; a plan stacked past a threefold spread goes
  on a grid in reading order) and stretches along the side the screen has room
  for; `planLayout()` fits every footprint, keeps the 48 px table minimum (the
  plan scrolls instead); `fitLabel()` stacks only the rows that fit inside the
  table (chord-aware for round tables), shrinks an amount instead of cutting it,
  and drops the waiter before the minutes; the full text stays in the title.
- `screens/floor-plan.tsx`: the live plan draws the spread layout; zoom scales
  sizes and positions together, is remembered per device and room, and works
  by pinch and ctrl + wheel; a mouse drag pans (and never opens a table).
- Floor editor: a table dropped, added or resized onto another slides to the
  nearest free spot (`freeSpot()`); a plan saved before this that still
  overlaps shows those tables in red, offers "Space out tables" and cannot be
  saved until they are apart.
- Tests: `test/hospitality/model/floor-layout.test.ts` (4/12/30/60 tables,
  round and square, 2-8 seats, PDA/tablet/desktop/TV, after fit and at every
  zoom). Rendered check: headless harness measures every table's drawn box
  and every label against its table at 360x740, 1280x800, 1366x768 and
  1920x1080.
