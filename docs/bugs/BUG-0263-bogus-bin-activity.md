# BUG-0263: Profiles showed a game called "bin" in Recent activity

- Area: Profile; Activity; Desktop
- Status: Fixed, watching
- Reported: 2026-12-02 (owner; reported once before and still there)

## Seen

People's profiles listed "bin, 2d ago" under Recent activity, as if they had
played a game called "bin". The desktop fix in 0.1.156 (commit 5225658714,
"a game found by Game Bar is named after its folder, not bin or x64") did not
make it go away.

## Cause

Windows' Game Bar keeps a `MatchedExeFullPath` for every program it once
treated as a game, and the desktop app lists those as installed games
(`gameConfigFolders` in `clients/desktop/src/main/launcher-stores.ts`). Before
0.1.156 the game was named after the folder holding the executable - for most
games a build folder, so `...\Fixture\bin\fixture.exe` was reported as
"Playing bin". Since commit e3cadad61e every reported game is also read back
from its playtime row (`UserGameTime`) into Recent activity, so a name reported
once stayed on the profile for the whole 90-day window.

Three things kept it there after the 0.1.156 fix:

- The rows already stored were never touched: `UserGameTime` (Recent activity)
  and `seenGames` (the hide list) still held "bin".
- The server stored whatever name a desktop app sent, and desktop apps older
  than 0.1.156 keep sending "bin".
- 0.1.156 still named runtimes as games: Game Bar matching
  `C:\Program Files\Java\jdk-21\bin\java.exe` gave "jdk-21", and an executable
  under only build folders fell back to its own name ("java", "node", "game").

## Changed

- `dashboard/packages/core/src/generic-game-names.ts` (new): one denylist of
  build folders and runtimes (`bin`, `x64`, `Binaries`, `release`, `java`,
  `javaw`, `node`, `python`, `electron`, `unity`, `ue4`, ...) plus a pattern
  for versioned runtimes (`jdk-21`, `jre1.8.0_401`, `python3.12`), and
  `isGenericGameName`. Dependency-free so the desktop app bundles it from
  source; the server uses the same list.
- Only the name is judged, never the program: a custom game `javaw.exe` named
  "Minecraft" keeps working, as does the built-in `minecraft.windows.exe`.
- Desktop (0.1.169): `gameNameFromExe` walks past every generic folder and
  returns nothing when only a runtime is left, and such a Game Bar match is not
  listed; `storeGameFolders` drops store records with a generic name; a custom
  game with one is skipped.
- Server: `gameReportSchema` reads a report with a generic name as "nothing
  running" (no 400 every minute for old desktop apps, and the card is cleared),
  and `reportGame` checks it again. Custom and remembered games use
  `realGameNameSchema`, so a stored "bin" entry is dropped on read and the add
  dialog refuses one as it is typed.
- Read time: `recent.ts`, the live card (`activitiesFor`) and the playtime
  badges (`gameTime` in `lib/badges/badge-service.ts`, Game Time and Game
  Variety) leave out a stored game with a generic name. The SQL readers use
  `genericGameNameSql` (`presence-activity/generic-games-sql.ts`), the same
  list and pattern as `isGenericGameName`.
- No playtime is deleted. `UserGameTime` rows with a generic name are kept and
  only filtered where they are read; a real game misnamed "bin" takes its own
  name back (the upsert on `userId, key` rewrites `name`) the next time a fixed
  desktop app reports its program, and its hours count again.
- Cleanup: `purgeGenericGames` (`presence-activity/service.ts`) deletes only
  live game `UserActivity` rows with a generic name - transient cards the next
  report replaces. Idempotent; run at every start from `instrumentation-node.ts`.

## Verified

- Vitest (`--maxWorkers=1`): `test/presence/activity-rules.test.ts`,
  `test/presence/activity-service.test.ts`,
  `test/chat/profile-recent-activity.test.ts`, `test/badges/badge-service.test.ts`
  and 15 related web suites;
  desktop `test/main/game-detect.test.ts`, `test/main/game-library.test.ts`
  and 5 related suites.
- `tsc --noEmit` for the web app, `@polaris/core` and the desktop app; the
  desktop bundle builds.
- Not run against a real PostgreSQL: the `purgeGenericGames` statement and
  the badge filter are asserted on their text and values only.

## If it happens again

Collect the profile's Recent activity entry name, the `UserGameTime` row
(`key`, `name`, `lastReportAt`) and the desktop app version. A new generic
word goes into `GENERIC_GAME_NAMES`; stored rows are hidden at once and live
cards are removed at the next start.
