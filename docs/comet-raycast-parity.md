# Comet: Raycast parity

Comet, the Polaris launcher, is meant to do everything Raycast does, cut by
what each surface can actually do. This is the working inventory: every Raycast
built-in feature, what Raycast does (with the source), where Comet stands, the
gap, and which surfaces can offer it. A feature a surface cannot do is hidden
there, never offered and then refused. Keep the Status column current as work
lands, so the next person can resume from here.

Sources: the Raycast manual index (manual.raycast.com/llms.txt) and its pages,
cited per row as `manual/<page>`; the Raycast changelog (raycast.com/changelog);
the owner's Raycast for Windows screenshots (root search with the "Quick AI
[Tab]" hint, the calculator card, the Emoji & Symbols grid). Third-party store
extensions are not features; the extension platform is.

## The surfaces

| Surface | What it is | What only it can do |
| --- | --- | --- |
| D Desktop | Alt+Space window (`clients/desktop/src/main/launcher.ts`), showing the dashboard's palette, or its own offline panel (`renderer/launcher.tsx`, English only) | Programs, the system clipboard, the OS (lock, sleep, windows, local files), system-wide keys |
| W Web palette | Ctrl+K in the dashboard (`apps/web/src/components/command-palette.tsx`) | Everything in the instance: pages, records, people, commands |
| E Browser extension | The on-page launcher (`apps/extension/src/entrypoints/launcher-ui.tsx`) | The page in front: its fields, its selection, its tab |
| M Mobile app | The dashboard in the phone shell | Share sheet, widgets |
| T TV | The TV launcher (`tv/launcher`) | Remote-driven search over media and apps |

Rules every row follows: one command registry with per-surface availability,
one ranking (`@polaris/core` `frecency`), settings per account in Comet's
settings page, nothing that needs a terminal, the desktop stays light (nothing
new on a timer).

## Matrix

Status: **have**, **partial**, **missing**, **n/a** (not Polaris's to do, hidden).

### Root search and navigation

| Feature | Raycast (source) | Comet today | Gap | Surfaces | Status |
| --- | --- | --- | --- | --- | --- |
| Root search | One field for apps, files, commands, actions (manual/search-bar) | The palette everywhere; desktop adds programs, clipboard, web. Every palette row says its kind at the right: Command, Page, App, Application, Game, Quicklink, Link, Clipboard, Plugin, and resource kinds. Polaris's results and the computer's programs and system commands are one ranking by how the name answers the text (exact, start, word start, inside, then a keyword or description match), with use deciding within one step, in the palette, the desktop's own panel and the extension (BUG-0288) | Kind on record hits (they show their status there instead); the desktop's own panel rows | D W E | partial |
| Quick AI hint | Fixed "Quick AI [Tab]" at the right of the field; Tab sends the text to Quick AI; hint can be hidden in settings (manual/ai/quick-ai) | In PR #1285: hint in the field, Tab opens Quick AI, the "Ask Polar" row removed; desktop offline panel: the same hint, Tab opens Polar's window with the question, no "Ask Polar" row | Setting to hide the hint; Tab on an empty field opening an empty prompt | W (D through the palette) | partial |
| Frecency ranking | Picked more and more recently ranks higher; Reset Ranking action (manual/search-bar) | Desktop ranks programs by use (`launcher-usage`); web palette keeps recent searches only | Same ranking in the palette and extension; Reset Ranking | D W E | partial |
| Favorites | Pinned items on top of an empty search, reorderable from the action panel (manual/search-bar) | Ctrl+K Add to / Remove from Favorites, Move Up / Down; listed first on an empty search; stored per account (`LauncherItem`); Settings > Search lists them (feat/launcher-favorites) | Extension launcher | D W E | partial |
| Aliases | Short keyword per command; exact alias match ranks first; alias + space fills the first argument (manual/command-aliases-and-hotkeys) | Ctrl+K Set Alias (typed in the field); an exact alias, then aliases it starts, lead any ranking (feat/launcher-favorites) | Alias + space filling an argument; extension launcher | D W E | partial |
| Hotkey per command | Global hotkey for any command (manual/command-aliases-and-hotkeys) | Ctrl+K Set Hotkey in the desktop launcher; desktop 0.1.165 holds each key system-wide and opens the row's page (feat/launcher-favorites) | Hotkeys for host rows (programs, system commands), not only pages | D | partial |
| Action panel | Ctrl/Cmd+K on every item: favorites, hotkey, alias, copy deeplink, disable, reset ranking (manual/action-panel) | Desktop program rows (Treat as Game/App), the calculator card (copy, put in search, copy question and answer), and in the palette every page, app and record row: Open, Open in New Tab (not in a host window), Copy the Link, Copy the Name | Favorites, alias, hotkey, reset ranking, copy deeplink, disable (need per-account storage); the desktop panel's own rows | D W E | partial |
| Footer | Primary action + "Actions Ctrl K" in the footer (screenshots) | Move/Open hints; primary action + Actions on the calculator card and host rows | Primary action named per row ("Open Command", "Copy to Clipboard") | D W E | partial |
| Fallback commands | 'Use "x" with...' list: Search Files, Define Word, Google, DuckDuckGo; user-editable (manual/search-bar, screenshot) | Web search rows from the desktop host; labeled 'Use "x" with...' under a calculator answer | Configurable fallback list on every surface; web palette has no web search row | D W | partial |
| Deeplinks | `raycast://` opens any command (manual/action-panel "Copy Deeplink") | Ctrl+K Copy Deeplink gives `polaris://open?server=...&path=...` for any page, app or record row (feat/launcher-favorites) | Deeplinks to commands that take arguments | D | partial |
| Navigation: search menu items, switch windows | Trigger the front app's menu items and switch windows (manual/navigation) | None | Per-OS accessibility APIs | D | missing |
| Hyper key | Caps Lock as a shortcut layer (manual/hyper-key) | None | OS-level remap; needs a driver | D | n/a |

### Core features

| Feature | Raycast (source) | Comet today | Gap | Surfaces | Status |
| --- | --- | --- | --- | --- | --- |
| Calculator | Expression left, answer right; math, %, units, currency (crypto, per-time rates), time zones, dates; Enter copies, Cmd+Enter pastes, Copy Question and Answer, Swap Units, Refresh Currencies, history (manual/calculator) | Same parser (`@polaris/core` `calculate.ts`) for web and desktop; in PR #1285: two-cell card with pills, Enter copies, Ctrl+Enter puts it in the search, Ctrl+K actions; recent searches keep copied answers; the desktop's offline panel draws the same card (`@polaris/core` `calculationCardView`, `@polaris/ui/calculation-card`), Enter copies, Ctrl+Enter puts it in the field | Swap Units, Refresh Currencies, a History view, expression precedence in the left pill, an action panel on the desktop panel's card | D W | partial |
| Emoji & Symbols | Grid (6-10 columns, Ctrl +/-), category filter dropdown, search by name/category/custom keywords, AI results, skin tones, pinned on top, Enter pastes, Ctrl+Enter copies, Copy Unicode, footer names the selected item (manual/emoji-symbols, screenshot) | "Search Emoji & Symbols" in the palette (desktop through it): every Unicode 15.1 emoji plus arrows, math, currency, punctuation and shapes, 8-column virtual grid, category dropdown, search in every locale (CLDR names and keywords, plus chat's words), favorites and recently used on top, skin tone, Enter copies, Ctrl+Enter pastes where the host can, Ctrl+K: copy, paste, copy name, copy code point, favorite, skin tone; footer names the tile | AI results, custom keywords, Ctrl +/- column count, the extension | D W | partial |
| File search | Inline in root search; Search Files with a details panel of metadata, Recently Used, content search, Quick Look, sort by date/name, Open in Terminal, exclude from index (manual/file-search) | Web: the "/files" command (also "/file", "/drive") walks every drive the reader can open server-side with Drive's refusals, ranked and paged 20 at a time; list with a detail panel (preview of pictures, PDFs' first page, video/audio with length, a text file's opening lines; kind, size, where, created, modified, dimensions, EXIF camera/lens/taken/exposure, position only for the owner); Ctrl+K: Open, Open in Drive, Copy the Link, Download, Share the File (feat/launcher-file-search) | Inline file rows in root search (Drive keeps no name index, so a walk per keystroke is too costly), Recently Used on an empty "/files", content search, desktop local file index | D W | partial |
| Clipboard history | Searchable history, text/images/files, pin, paste into front app, retention, exclude apps (manual/clipboard-history) | Encrypted text history on desktop, retention, clear | Images and files, pins, paste into the front app, excluded apps | D | partial |
| Snippets | Keyword expansion anywhere, dynamic placeholders (manual/snippets, manual/dynamic-placeholders) | Settings > Search: write, share with an organization, import and export Raycast's JSON; Comet finds one by keyword, name or text, asks for its arguments in the field, pastes it into the program in front on the desktop and copies it on the web (feat/comet-snippets) | Expansion while typing: not on the desktop (needs a system-wide keyboard hook: a native keylogger-shaped module antivirus flags, Accessibility/Input Monitoring on macOS, impossible on Wayland); the extension expanding in page fields is the safe place, not built yet. `{cursor}` is not honored after a paste | D W E | partial |
| Quicklinks | Saved URL with `{query}`, opened by name, shareable in teams (manual/quicklinks) | Settings > Search: add, edit, delete, import and export Raycast's JSON, share with an organization (its admins change them); the palette finds them by name or alias, the text after the alias fills the first argument and the rest are asked in the field; placeholders `{argument}` (name, default, options), `{query}`, `{clipboard}`, `{date}`/`{time}`/`{datetime}`/`{day}` with offset/format/locale, `{uuid}`, modifiers; desktop 0.1.167 opens one in the chosen browser (feat/comet-quicklinks) | File paths and app deeplinks (refused: the instance page must not make the desktop open arbitrary handlers); Autofill from the open tab; tags; extension launcher | D W E M | partial |
| Notes / floating notes | Quick notes synced, floating window (manual/notes) | The Notes app | "Create note" command and a floating always-on-top note (desktop) | D W | partial |
| Focus | Block apps and sites for a period (manual/focus) | Notification quiet hours per account | Timed focus from the launcher; site blocking in the extension | D W E M | missing |
| Applications | Launch, quit, configure apps (manual/applications) | Programs and store games with icons | Quit / show in folder actions | D | partial |
| Translate | Translate between languages inline (manual/translate) | The Translate app | Inline launcher answer when the account has the app | D W E | partial |
| Calendar / My schedule | Upcoming meetings, join with one step; today's events on an empty search (manual/calendar, manual/search-bar) | The Calendar app | "Next meeting" row and join action | D W | partial |
| Screenshots | Search, preview and open captures (manual/screenshots) | None | Index of the screenshots folder | D | missing |
| Window management | Halves, thirds, maximize, displays, layouts (manual/window-management) | Window tracking for the app only | Native window APIs per OS | D | missing |
| System commands | Lock, sleep, restart, toggles (manual/system-commands) | Lock, sleep, restart, shut down, log out, empty bin with confirmation | System toggles (dark mode, volume) | D | partial |
| Script commands | Scripts as commands (manual/script-commands) | None | Sandboxed scripts added from Settings | D | missing |
| Run (Windows) | Run dialog replacement (manual/run) | None | Same boundary as script commands | D | missing |
| Kill process | Store extension, widely used | None | List processes, end one with confirmation | D | missing |
| Color picker | Store extension (Raycast-maintained) | None | Pick from screen (desktop), palette history | D | missing |
| Define word | Fallback "Define Word" (screenshot) | None | Needs a dictionary source | W | missing |
| Contacts | Contacts extension | "@" scope finds people | - | W | have |
| Games | Launch PC games from stores, Game Mode (manual/games) | Store games, Treat as Game/App | - | D | have |
| Auto quit | Quit idle apps (manual/auto-quit) | None | A foreground watcher on a timer, against "stays light" | D | n/a |

### AI

| Feature | Raycast (source) | Comet today | Gap | Surfaces | Status |
| --- | --- | --- | --- | --- | --- |
| Quick AI | One-off answer in the launcher, Ctrl+J to continue in chat (manual/ai/quick-ai) | Quick AI view with Polar, continue in chat, paste/copy | Hide-hint setting, empty prompt | D W | have |
| AI Chat | Conversations with history, memory, tools (manual/ai/ai-chat) | Polar | - | W D | have |
| AI Commands | Saved prompts on the selection (manual/ai/ai-commands) | Polar presets, not launcher commands | Presets as Comet commands; extension passes the page selection | D W E | missing |
| AI Extensions, MCP, agents, skills | Tools from extensions and MCP (manual/ai/*) | Polar tools and MCP | Reachable as launcher commands | W | partial |
| Dictation | Speech to text (manual/ai/dictation) | Voice widget, not wired | Launcher entry | D | partial |
| Screen awareness | Ask about the screen (manual/ai/screen-awareness) | None | Capture with consent each time | D | missing |

### Platform

| Feature | Raycast (source) | Comet today | Gap | Surfaces | Status |
| --- | --- | --- | --- | --- | --- |
| Extensions and store | Store, per-account installs, developer API (manual/extensions) | Polaris apps marketplace and app extension registry | Apps contributing launcher commands with arguments | D W E | partial |
| Themes | Curated themes, Theme Studio (manual/themes) | Follows the dashboard theme | Launcher-specific themes | D W E | partial |
| Cloud sync | Data across devices (manual/cloud-sync) | Account-stored data follows the person | Desktop-only lists stay on the computer by design | W E | have |
| Import / export | Settings backup (manual/import-export) | Whole-Polaris export | Launcher settings on the computer | W D | partial |
| Teams | Shared quicklinks, snippets, extensions (manual/teams) | Quicklinks and snippets shared with an organization (feat/comet-quicklinks, feat/comet-snippets) | Extensions | W | partial |
| iOS keyboard, widgets, share | (manual/ios) | Mobile shell | Native surfaces | M | missing |

### From the changelog, GitHub and community posts

Sources: raycast.com/changelog (v2.5 to v2.14 read in full on 2026-12-02;
earlier versions through manual.raycast.com/v1), the most-reacted feature
requests in github.com/raycast/extensions issues, and community posts
(hulry.com/raycast-tips, chorus.fm "Little Raycast Gems", dev.to "Three Raycast
features you installed but never use"). r/raycastapp threads were not indexed
by search; the posts above quote the same tips.

| Feature | Raycast (source) | Comet today | Gap | Surfaces | Status |
| --- | --- | --- | --- | --- | --- |
| Hide the Quick AI hint | Setting, the key still works (changelog v2.6) | Hint always shown when offered | Comet setting | D W | missing |
| Fallback management | Add, remove, reorder fallbacks from root search's action panel (v2.14) | Fixed list from the desktop host | Per-account fallback list | D W | missing |
| Calculator: money helpers | Tips, tax, VAT, bill splitting (v2.12) | Percent on amounts (`539 + 21%`) | "15% tip on 80", "split 120 by 4" | D W | partial |
| Calculator: dates | Week numbers, time left, days since, zone abbreviations (v2.12) | Days until/ago, weeks until, zones by city | Week numbers, zone abbreviations ("5pm PST") | D W | partial |
| Calculator: lookups | Weather, flights by number, travel times, places (v2.12) | None | Needs data sources; weather could come from Places | D W | missing |
| Calculator: colors | Convert, adjust, mix colors, contrast check (v2.13) | None | Pure functions in core, no source needed | D W E | missing |
| Calculator: units and constants | Physical constants, chemistry, pace, download times, notes, text functions (v2.12) | Units, bases, fractions | The extra families | D W | partial |
| App alternate names | Alternate names and Spotlight keywords for app search (v2.5) | Initials and aliases in the desktop matcher | Per-app user names | D | partial |
| Restart frontmost app | Command (v2.9) | None | Desktop command | D | missing |
| Page Up / Page Down in lists and grids | (v2.7) | Arrows only | Keys in the palette | D W E | missing |
| Quick delete | Ctrl+X removes the selected clipboard entry or recent item (community tip) | Clear all, forget one recent with a button | Ctrl+X on the row | D W | partial |
| Send window / element to AI | Pick a window or an on-screen element and ask (v2.7, v2.8) | None | Desktop capture with consent | D | missing |
| Browser use by AI | AI reads tabs, history, bookmarks, fills forms (v2.14) | The extension reads the page in front | Polar tool through the extension | E | partial |
| Raycast as an MCP server | Agents use Raycast's tools (v2.13) | Polaris MCP server | Comet commands as MCP tools | W | partial |
| Contacts: create, edit | Create Contact command (v2.12) | "@" finds people | Create from the launcher | W | missing |
| Snippet import | From macOS Text Replacements and Alfred (v2.14) | Raycast's JSON (feat/comet-snippets) | macOS Text Replacements, Alfred, Espanso | W | partial |
| Region settings | Location, temperature unit, currency (v2.14) | Display preferences per account | - | W | have |
| Automatic backups | Weekly data backups (v2.13) | Whole-Polaris export, server backups | - | W | have |
| Extension API: list + detail side by side | Top-voted request (github raycast/extensions) | `SearchPanel` takes an `aside` beside the list; the Files command is the first user | Other commands (records, clipboard) using it | D W | partial |
| Extension API: commands with arguments | Top-voted request (github raycast/extensions) | App commands that take a value ("table 4") | Typed arguments per command | D W E | partial |

## Build order

Batches by value, each its own PR with tests:

1. Calculator card and the Quick AI hint (PR #1285).
2. Emoji & Symbols: grid with category dropdown, search, pins and recent,
   skin tones, footer naming the selected item, Enter copies (web palette,
   desktop through it; extension after).
3. File details panel: Drive files in the palette with metadata (size, kind,
   created, modified, dimensions, EXIF) and a preview; desktop local files next.
4. Row anatomy (type label at the right) and the action panel on every row:
   favorites, aliases, reset ranking, copy deeplink.
5. Quicklinks and fallback commands configurable.
6. Clipboard: pins, images, paste into the front app.
7. Snippets with expansion (extension first).
8. Window management, kill process, color picker (desktop).
9. AI commands, focus, calendar next meeting, floating notes, screenshots.

## Landed

| Slice | Surface | Where |
| --- | --- | --- |
| Frecency ranking | D | `packages/core/src/frecency.ts`, `clients/desktop/src/main/launcher-usage.ts` |
| System commands | D (own panel and the dashboard's palette in the window) | `packages/core/src/launcher-commands.ts`, `clients/desktop/src/shared/system-commands.ts`, `apps/web/src/lib/search/search-host.ts` |
| Program actions on Ctrl+K (Treat as Game / Application) | D | `apps/web/src/components/command-palette.tsx`, `clients/desktop/src/renderer/launcher.tsx` |
| Calculator card and Quick AI hint | W (D through the palette) | PR #1285: `apps/web/src/components/calculation-card.tsx` |
| Emoji & Symbols | W (D through the palette) | `apps/web/src/components/emoji-symbols.tsx`, `apps/web/src/lib/emoji/` (catalog generated by `apps/web/scripts/emoji-catalog.mjs`) |
| Calculator card and Quick AI hint in the desktop's offline panel | D (own panel) | `packages/core/src/calculation-card.ts`, `packages/ui/src/search/calculation-card.tsx`, `clients/desktop/src/renderer/launcher.tsx` |
| Row kind at the right of each row | W (D through the palette) | `apps/web/src/components/search-rows.tsx` (`RowKind`, `entryKind`, `hostKind`) |
| Drive file search with the list + detail layout | W (D through the palette) | `apps/web/src/lib/search/file-search.ts`, `file-details.ts`, `components/search-file-details.tsx`, `lib/drive/exif.ts` |
| Ctrl+K actions on page, app and record rows | W (D through the palette) | `apps/web/src/components/command-palette.tsx` (`rowActionsOf`), `search-rows.tsx` (`RowActionRow`) |
