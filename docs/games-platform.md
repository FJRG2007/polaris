# Games as a platform

Status: proposal (2026-12-28). Owner's brief: Games is a store of games that
share one core - accounts, sign-in, rooms, progress - the way Steam games do.
This month there may be 100 games and in six months 3 million, some tiny and
some large, each updated on its own schedule. Nothing in the design may assume
the catalog fits in memory, in one file, or in one release of the Games app.

## Where it is today

- A game is a folder under `apps/arcade/src/games` and one line in
  `games/registry.ts`. The list is compiled into the Games app.
- A framed game (Skyline Roam) is a page under `apps/arcade/game/<id>`,
  served from the Games app bundle and drawn in an iframe. In a call the frame
  is sandboxed without `allow-same-origin` and talks to the app by `postMessage`.
- Party games (quiz, three, four, sea) are screens of the app. Their rules
  run on the server in `lib/party/engine.ts`, and matches live in process
  (`lib/party/match-store.ts`).
- Every game ships with the Games app: one game's fix is a new Games release,
  and the app's bundle grows with every game.

That works for five games. It does not work for a hundred, and it cannot work
for millions.

## Target design

### 1. A game is a package with its own manifest

Each game is its own versioned, signed artifact, published apart from the Games
app and from Polaris. `game.json`:

| Field | Meaning |
|---|---|
| `id`, `version` | Reverse-DNS-like id, semver. A match is pinned to one version. |
| `sdk` | The Games SDK level it needs (`MAJOR.MINOR`, the same rule as `hostApi` in [app-bundles-contract.md](app-bundles-contract.md)). |
| `kind` | `frame` (a page in a sandboxed iframe), or `frame+rules` (also a server rules module). |
| `players` | min/max, and `modes`: solo, computer, same-device, online, tv, phone-pad. |
| `inputs` | remote (d-pad + OK + back), gamepad, touch, keyboard, pointer. The library filters on them: on a TV only remote/phone games show. |
| `locales` | The languages its text and word lists exist in; each player plays in their own. |
| `media` | cover (16:9), icon, screenshots, trailer, by locale. |
| `services` | What of the core it uses: rooms, leaderboards, achievements, saves, chat, voice. Declaring is the permission; nothing undeclared is reachable. |
| `size`, `rating`, `categories`, `tags` | For the store and filters. |

The manifest is validated with one schema (zod) at publish time and again at
load. A manifest with a newer `sdk` than this Polaris is shown as "needs an
update", never loaded.

### 2. The catalog is a service, not a file

- Today's app catalog is one signed `catalog.json`. That is fine for apps
  (tens) and wrong for games (millions).
- The games catalog is an index the instance queries: search, filters,
  categories and featured lists, cursor-paginated. Each record is signed on its
  own (Ed25519, the key of [addons-delivery.md](addons-delivery.md)), so a
  record can be cached and checked anywhere.
- The instance stores only what its people touched: installed games, recent
  plays, favorites, their records. The rest stays remote until it is opened.
- Featured and top lists are precomputed (one cheap read each). The catalog
  never counts rows to draw a page.
- Offline instances keep working with what they already installed.

### 3. Code is fetched when first played

- A game's files are a content-addressed archive (hash in its record). The
  instance downloads it the first time somebody plays, checks the hash and the
  signature, and keeps it on the data volume under an LRU size limit. Popular
  games stay; a game nobody has played for months is evicted and fetched again
  if needed.
- Updates are per game: a new version is fetched in the background. Running
  matches finish on their version; new matches use the new one.
- The Games app stops carrying games. It is the store, the library, the player
  and the core. It does not grow with the catalog.

### 4. One core every game shares (the Games SDK)

A game talks to the core only through the SDK, over `postMessage` from its
sandboxed frame (no same-origin, a strict CSP, no network except its own
files and the SDK). Each service is versioned with the SDK level:

- **Identity:** the Polaris account, or a guest where the admin allows it
  (Management > Polaris apps > Games > Settings). Name, avatar, locale.
- **Rooms and matchmaking:** create/join by code, link or invite (Share to
  Polaris people), public list, quick match, bots to fill seats.
- **Authoritative rules (`frame+rules`):** the server runs the game's rules
  module in an isolated worker with CPU, memory and time caps and no I/O. It is
  deterministic, takes actions and returns state plus per-player views. Clients
  never decide outcomes, which stops cheating and lets a TV, a phone and a PC
  share one match. Today's party engine becomes the first rules modules.
- **Input:** one layer for TV remote, gamepad, phone pad, touch and keyboard.
  A game reads intents (move, confirm, back, aim), not keys. Every game is
  playable with the TV's own remote unless its manifest says it cannot be.
- **Audio:** sound effects and music with per-user volume and mute, and one
  global mute. Ducking under voice in a call.
- **Presentation kit:** full-screen layout, player header (avatar, score,
  per-turn clock), in-match chat, turn and win animations, so every game feels
  alive at no cost to its author.
- **Progress:** cloud saves (per user and game, with a quota), achievements,
  leaderboards (top N plus around-me, bounded queries, daily/weekly/all-time),
  stats.
- **Social:** friends and presence from Chat, invites as real messages, voice
  through calls, report and block.
- **Policy:** the admin decides guests, who may play with others, age
  ratings, and which categories are allowed.

### 5. Scale rules

- No list is unbounded: catalog pages, leaderboards, room lists and match
  histories are cursor pages with an index for each filter and sort.
- Matches: one match lives on one node. A room code carries its node, so no
  lookup is global. In-process today, a shared store later, the same API.
- Every game's assets are static and cacheable (immutable URLs by hash).
- CI builds and tests only the games that changed (one workflow, path
  filters by game).

### 6. Building games here

- `games/<id>/` in the repo, each with `game.json`, its page, an optional
  `rules.ts` and its tests. The template has the SDK, the input layer, audio and
  the presentation kit already wired.
- A game is "done" only when it has: animation and sound, its own art and
  cover, full-screen layout, TV remote + phone + keyboard play, every locale,
  computer opponents where the genre allows, tests of its rules.
- Third-party publishing later: signed submissions, automated checks of the
  manifest and the sandbox, review, then the catalog.

## Phases

| Phase | What | Result |
|---|---|---|
| 0 | `game.json` schema, the SDK bridge, input layer, audio, presentation kit; move the 5 games to packages | Every game feels alive; adding a game no longer touches the Games app |
| 1 | Rules modules in isolated workers; rooms, bots, clocks, chat for every game | Any game is online, on a TV and with phones |
| 2 | New games in batches (classics, cards, word and drawing games, arena, physics) | The library fills up |
| 3 | Catalog service, per-game signed archives, fetch on first play, per-game updates | Millions of games without growing the app |
| 4 | Progress (saves, achievements, leaderboards) and third-party publishing | A store, not a folder |

## Decisions (owner, 2026-12-28)

1. **Catalog on GitHub**, like Polaris apps and device plugins. Not one
   `catalog.json`: a sharded index (a small signed root naming signed shards by
   category and by id prefix, plus featured and top lists), each game's archive
   an asset addressed by its hash. An instance reads the root and only the
   shards it needs, and caches them. This holds well into tens of thousands of
   games; GitHub's limits (assets per release, API rate, no server-side search)
   are what would move it to a service later, behind the same signed records.
2. **Only games built here** for now; third-party publishing later.
3. Two agents at a time.
