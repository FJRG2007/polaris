# Comet against Switchblade

The bar set for Comet's design and speed is Switchblade
(github.com/anomalyco/switchblade, MIT, commit `cdaf633`): a native launcher
drawn with wgpu. This is the working inventory against it. Comet keeps its own
name and identity, and no Switchblade code is used. The Raycast feature
inventory stays in `comet-raycast-parity.md`; this one does not repeat it.

Paths: `sb:` is Switchblade's tree, the rest is this repository
(`main/`, `renderer/`, `shared/` are under `clients/desktop/src/`).

## Speed

| What | Switchblade | Comet before | Comet now | Status |
| --- | --- | --- | --- | --- |
| Window ready before the key | Resident process | Hidden window made 4 s after start and kept (`main/launcher.ts` `warm`) | Same | have |
| Network on a keystroke | None for local results | The first keystrokes waited up to 1.5 s for the index, also when a stale one was held; a money sum waited up to 1.5 s for rates | Never waited on: answered from what is held, the panel asks again when it lands | done |
| Disk on a keystroke | Index in memory | Rows waited for every program's picture to be read | 12 ms at most; the 400 likeliest are read ahead | done |
| Ranking, 300 programs + 500 entries (p50 / p95) | see below | 1.8 / 2.2 ms | 0.4 / 0.9 ms | done |
| Ranking, 4000 programs + 5000 entries (p50 / p95) | see below | 21 / 24 ms | 5.7 / 8.1 ms | done |
| Opening animation | None | Fade and zoom of the dashboard's dialog | None | done |
| First frame of the next open | Fresh | The last query and its rows until the reset landed (own panel) | Emptied as it is put away | done |
| Hotkey to first frame | Not published | Not measured | Not measured: needs a visible window. `perf.log` has a `launcher-show` line per open, with geometry only | unmeasured |
| Idle memory and CPU | Not published | Not measured | Not measured: needs the packaged app running. By construction: one hidden renderer, no timer unless clipboard history is on (1 s) | unmeasured |

Switchblade's published numbers (`sb:bench/baseline.json`, macOS arm64,
CPU-only: none of them includes drawing a frame): `summon_p50` 51 us (ranking
the empty query), 14 queries over 40,000 files 2.3 ms in total, one calculation
315 ns, one arrow step 1.8 us, binary 9.4 MB. Comet's ranking numbers above are
Node 22 on Windows x64 over generated names, so they compare only with
themselves.

A native or Rust rewrite of the window is not proposed: nothing measured here
points at Electron for what a reader waits on, the window being made ahead and
only shown on the key. Hotkey-to-frame on a real machine is what would change
that.

## Design

| What | Switchblade (`sb:src/ui/design.blood`) | Comet (before this work) |
| --- | --- | --- |
| Panel | 750 x 460 pt, fixed height | 576 px wide (768 with a detail pane), height follows the rows (`dashboard/packages/ui/src/search/search-panel.tsx` `SEARCH_BOX`) |
| Corner radius | 22 pt (8 under Windows DWM backdrops) | 12 px (`dialog-surface.ts` `rounded-xl`) |
| Search field | 56 pt, 18.5 pt type, no divider pill | 48 px, 14 px type |
| Row | 36 pt, one line, context at the right | About 52 px, name over context |
| Row type / icon | 14 pt / 22 pt, radius 5 | 14 px / 16-18 px |
| Selection | Inset pill, radius 12 | Full row, radius 6 |
| Footer | 44 pt, action bar with keycaps | About 36 px, keycaps (`shortcuts/key-cap.tsx`) |
| Spacing | One left spine at 19 pt | 12-16 px |
| Animation | Motion inside the panel; summon is instant | Dialog fade and zoom on open |
| Blur / vibrancy | Liquid glass, Mica, Acrylic per OS (`sb:src/ui/glass.blood`) | Opaque panel in a transparent window |

Vibrancy stays a gap: Comet's window is larger than its panel and clear around
it, and a system material fills the whole window. It needs a window that
resizes to the panel first.

Applied to the launcher window (not the dashboard's palette): 750 x 460 fixed
box, 22 px radius, 56 px field with 18.5 px type, 36 px one-line rows with the
context at the right, 22 px icons, inset 12 px-radius highlight, 44 px footer
(`main/launcher-placement.ts` `PANEL_DESIGN`). Colors stay the theme's.

## Features

| Feature | Switchblade | Comet today | Gap |
| --- | --- | --- | --- |
| Search apps, commands, ranked by use | `sb:src/search/` | `main/launcher.ts` `rowsFor`, `main/launcher-usage.ts` | - |
| File search | `sb:src/search/` | Drive's files through `/files` in the dashboard palette | Files on the computer |
| System settings pages | `sb:src/search/` | Windows and macOS pages by name or another word (`shared/system-settings.ts`) | Linux |
| Calculator, units, %, time zones | `sb:src/calc/` | `dashboard/packages/core/src/calculate.ts`, `shared/quick-answer.ts` | - |
| Clipboard history | `sb:src/clipboard/` | Encrypted text, retention, concealed copies skipped (`main/launcher.ts` `watchClipboard`, `shared/clipboard-history.ts`) | By app, by day, images, pins, queue and paste several |
| Window snapping and switching | `sb:src/windows/` | None | All |
| Storage and uninstall (macOS) | `sb:src/storage/` | None | All |
| Emoji | `sb:src/emoji/` | Dashboard palette | - |
| Snippets, Quicklinks | `sb:src/snippets/`, `sb:src/quicklinks/` | Dashboard palette, shared with organizations | - |
| Translation | `sb:src/translator/` | The Translate app | Inline answer |
| Weather | `sb:src/weather/` | None | All |
| Timers | `sb:src/timers/` | None in the launcher | Command |
| Extensions (text file, WebAssembly) | `sb:src/extensions/`, `sb:src/plugins/` | Polaris apps and device plugins | Commands an app adds with arguments |
| `ctl` command line | `sb:src/control/` | None | Against "no terminal": not wanted |
| MCP server | `sb:src/control/mcp.blood` | Polaris's MCP server | Comet's commands as tools |
| Linux programs | `sb:src/search/` | Not indexed (`main/launcher-apps.ts`) | `.desktop` entries |
