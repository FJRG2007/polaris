---
id: BUG-0288
title: Searching "discord" in Comet lists Webhooks before the installed Discord app
status: fixed-watching
area: search
location: dashboard/apps/web/src/components/command-palette.tsx
related:
  - dashboard/packages/core/src/search-text.ts
  - dashboard/packages/ui/src/search/search-match.ts
  - clients/desktop/src/main/launcher.ts
  - clients/desktop/src/shared/launcher.ts
  - dashboard/apps/extension/src/entrypoints/launcher-ui.tsx
  - dashboard/apps/web/test/search/palette-host-ranking.test.tsx
  - clients/desktop/test/main/launcher-ranking.test.ts
  - docs/comet-raycast-parity.md
reported: 2026-12-03
fixed: 2026-12-03
fix_commit: "fix(launcher): a program named what you typed comes before a page that only mentions it"
---

## What was seen

In Comet (Polaris Desktop's Alt+Space launcher), typing "discord" listed the
Webhooks page above the Discord app installed on the computer. Raycast, which
Comet follows, puts an item whose name is the text first.

## Cause

- The launcher window draws the dashboard's palette, which builds its list
  from separate searches: Polaris's own pages and records
  (`core.searchItems`), then the rows the desktop adds (programs, system
  commands). Each search was ranked on its own and the lists were then
  joined in a fixed order, Polaris's first. A Polaris row found only through
  a keyword or its description ("Discord" in Webhooks' words) therefore
  always came before a program whose name was exactly the text.
- The desktop's own panel (used when the server does not serve `/launcher`)
  had the same shape: the index, the pages, the plugin pages, the system
  commands and the programs were each ranked by `rankedMatches` and appended
  in that order, so a description match on an index entry (score 10) came
  before an exact program name (score 100).
- The extension's on-page launcher kept its entries in catalog order, so a
  match in the context line counted the same as one in the name.

## What changed

- `@polaris/core` `nameMatchRank(name, query)`: the title steps
  `searchItems` already used (exact 0, start 1, every word starts a word 2,
  inside 3; null otherwise), exported so rows found by other searches can be
  ranked by the same rule. `searchItems` now uses the same helper.
- `@polaris/ui` `byNameMatch(rows, query, nameOf)`: a stable sort by that
  rank, rows found only by something else last, each search's own order
  (and use) kept within one step.
- Palette: Polaris's results and the host's program and system rows are one
  list ranked by `byNameMatch`; a host answer still leads them, Polar, the
  clipboard and the web searches still follow. A scoped search keeps its
  lookup's order.
- Desktop panel: every list is scored with `scoredMatches` (match plus use)
  and the rows are added from one ranking (`rankAcross`). The "games"
  command's list still leads, as what the command asked for.
- Extension launcher: matches are ordered by `byNameMatch`.

## Verified

- `apps/web/test/search/palette-host-ranking.test.tsx` renders the palette
  with a host answering an installed "Discord" and an index holding
  "Webhooks" (Discord in its description) and "Discord bot": Discord first,
  Discord bot before Webhooks; equal steps keep the host's order. Fails
  without the change.
- `clients/desktop/test/main/launcher-ranking.test.ts` asks the desktop's own
  panel the same: Discord first, a program found by its file name above a
  page found by its description. Fails without the change.
- Unit tests for `nameMatchRank` and `byNameMatch`.
- Not exercised: the packaged desktop app and the extension in a real
  browser.

## If it comes back

Note the exact text typed, which surface (desktop launcher, browser palette,
extension), and the order of the rows shown with their kind labels.
