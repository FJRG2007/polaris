# BUG-0385: A table row's actions stacked one on top of the other

- Area: UI (every list table with row actions)
- Status: Fixed
- Reported: 2026-12-13, by the owner (AI providers table)
- Where: `dashboard/apps/web/src/components/model-keys/model-keys-view.tsx`, `dashboard/apps/web/test/design/action-rows-wrap.test.ts`

## What happened

In Polar's AI providers table the switch, the edit button and the row menu sat
one above the other in every row instead of side by side, making each row about
three times taller. The same happened in 15 other tables: sessions, trusted
devices, passkeys, backups, servers, meetings, drop points, cameras and the game
server panels.

## Why

The button-wrap sweep (`docs/bugs/dashboard/BUG-0380-dialog-footer-buttons-spill.md`)
added `flex-wrap` to every end-aligned row of buttons, including the actions
row inside a table cell. That cell is only as
wide as its contents, so the browser wrapped each button onto its own line.

## Fix

- The 18 action rows inside a `<td>` now say `flex-nowrap`.
- `test/design/action-rows-wrap.test.ts` refuses a wrapping end-aligned row
  inside a table cell, and no longer asks such a row to wrap. Checked against
  the old `model-keys-view.tsx`: it fails there.
