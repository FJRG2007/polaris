# BUG-0150: List tables cut their badges to stubs and stacked them one per line

- Area: Dashboard
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: Account > Active sessions and a Minecraft server's Players table)

## Seen

On Active sessions the Device column was a sliver: the session name and every
badge read "Tem...", "This...", "A...", "GitH...", one badge per line, rows
about 200px tall, while the App column beside it was mostly empty. The machine
badge ("DRAGON") ran into the App column. On a Minecraft server's Players
table the Status cell took four lines ("Offline", "- Timed out", "Last on",
"35m ago") and the table scrolled sideways at about 1500px.

## Cause

- The name column of a list table carries `w-full max-w-0` so its truncated
  lines do not widen the table. On its own that lets every other column take
  its full width first, so the name column got whatever was left: 195px at
  1280, 24px at 1024. Every badge in it is `max-w-full`, so each was cut to
  the width of a few letters.
- The sessions table drew App and System at `md`, Domain at `xl`, so at 1280
  six fixed columns came before the Device column.
- The device group row and the "Other sessions" row spanned the table with a
  `colSpan` counted for the widest layout. Below it, the surplus span made a
  column of its own that the table handed width to.
- The machine badge set `max-w-[14rem]`, which replaced the badge's
  `max-w-full`, so it could be wider than its cell.
- The Players table had no column that gives, two badge columns each with a
  20rem floor (`TagList`), and a status cell that stacked three wrapping lines.

## Changed

- `dashboard/packages/ui/src/styles/tokens.css`: from `lg` up, a heading with
  `w-full max-w-0` has a 12rem floor - every list table at once.
- `dashboard/apps/web/src/components/sessions-table.tsx`,
  `device-session-rows.tsx`, `device-group-row.tsx`: App and System at `xl`,
  Domain at `2xl` and folded under the name until then (`FoldedColumns`); the
  group rows get one cell per column (`GroupRowCells`) instead of a span; the
  machine badge is capped at `min(14rem, 100%)`.
- `dashboard/apps/game-servers/src/screens/installed/minecraft-players.tsx`:
  Player is the column that gives; Address arrives at `2xl` and is folded
  under the name until then; Standing and Address chips wrap past 14rem;
  Status is two lines at most - the badge and why, then when.
- Same sweep: ARK and FiveM players tables (Player gives, status lines do not
  wrap), the game server list's status line, the security scan findings row
  (span counted for the columns drawn), the forum tag badge cap.

## Verify

`apps/web/test/design/list-table-layout.test.tsx` renders both tables with the
app's own Tailwind build and font in headless Chromium at 1280 and 1500px, in
en-US and es-ES, and fails on a badge or name cut short, a badge outside its
cell, a horizontal scrollbar, or a status cell taller than two lines. It ran
red on the old code (cut badges, "Polaris Terminal" overlapping, a scrollbar
at 1280, a 58px status cell) and green on the new. CI runs it in the job that
installs Chromium (`web-mls-native`).
