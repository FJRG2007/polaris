# BUG-0364: The activity history listed Fortnite twice and a Java folder as a game

- Area: Presence, desktop game detection
- Status: Fixed, watching (desktop 0.1.197)
- Reported: 2026-12-08
- Where: `clients/desktop/src/main/known-games.ts`,
  `clients/desktop/src/main/launcher-stores.ts`, the activity history in
  `dashboard/apps/web`

## What happened

- The activity history showed both "Fortnite" and "FortniteGame" for the same
  day.
- It showed "java-runtime-epsilon" as a game, beside "Minecraft / Shrinking"
  and "Minecraft / Lucky Block" from Polaris's own Minecraft servers.

## Cause

- "FortniteGame" is Epic's internal name for the game. One detection path took
  the name from the Epic library and another from the known games list, so one
  game got two names and two entries.
- "java-runtime-epsilon" is a folder of the Java runtime that the official
  Minecraft launcher ships. The known games list never matches a bare `java`
  program on purpose, because it would say "Playing Minecraft" about anyone
  running a build tool, so the folder name was shown instead of a game.

## What has to change

- One game, one key and one display name. The history also groups existing
  rows that differ only by such an alias, without rewriting them.
- `javaw.exe` running from the Mojang launcher's runtime folder counts as
  Minecraft, checked against the folder names Mojang publishes. A bare `java`
  still never counts, and a runtime folder is never shown as a game.
- Minecraft is one entry in the history. Opening it lists every server Polaris
  knows the person played on, with when, plus local play with no known server.
- Tests for the alias grouping, the runtime folder match and the Minecraft
  grouping.

## What was changed

- `packages/core/src/generic-game-names.ts`: the Mojang runtime folders
  (`java-runtime-alpha/beta/gamma/gamma-snapshot/delta/epsilon`, `jre-legacy`)
  are generic names and never a game. `GAME_ALIASES` and `canonicalGameName()`
  fold an alias such as "FortniteGame" into "Fortnite".
- Desktop `game-detect.ts`: `javaw.exe` inside one of those runtime folders is
  Minecraft (`inMojangRuntime`); bare `java` still never matches. Names taken
  from a store folder or an executable go through `canonicalGameName`
  (`launcher-stores.ts`). Desktop version 0.1.197.
- `lib/presence-activity/recent.ts`: stored rows are grouped by canonical name
  at read time (nothing is rewritten); Minecraft is one entry carrying a
  `servers` list (each server with its last-played time, plus a line with no
  name for local play). The profile row shows it behind a "See all" toggle
  (`recentServers.*` in en-US and es-ES).
- Tests: `game-detect.test.ts`, `profile-recent-activity.test.ts`.
- Not exercised: the toggle was not seen rendered, no Docker or GUI was used,
  and the web tests ran against the core sources with stubs for two packages
  not installed on the development machine.

## How to tell it is fixed

Play Fortnite from the Epic launcher and Minecraft Java from the official
launcher with the desktop app open. The history shows one Fortnite entry and
one Minecraft entry, and the Minecraft entry lists its servers.
