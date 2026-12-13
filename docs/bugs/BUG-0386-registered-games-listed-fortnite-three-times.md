# BUG-0386: Registered games listed Fortnite three times

- Area: Presence; Activity; Desktop game detection
- Status: Fixed, watching
- Reported: 2026-12-13 (owner)
- Where: `dashboard/packages/core/src/game-identity.ts`,
  `dashboard/apps/web/src/lib/presence-activity/`, `clients/desktop/src/main/known-games.ts`

## Seen

Account > Privacy > Activity, "Registered games", listed one game three times:
"Fortnite - Last played last week", "FortniteGame - Last played last week" and
"FortniteGame - Last played 2 weeks ago". Turning one off left the others on.

## Cause

A game was keyed by the program the desktop app saw (`gameKeyOf`), and
nothing said that several programs are one game. Fortnite runs as
`FortniteClient-Win64-Shipping.exe`, its anti-cheat builds (`_EAC_EOS`,
`_EAC`, `_BE`) and `FortniteLauncher.exe`; the built-in list knew only the
first. Any other Fortnite program was found through its store folder and
named by the folder ("FortniteGame") - BUG-0364 fixed that name in desktop
0.1.197, but older desktop apps keep sending it, the server stored whatever
key and name arrived, and BUG-0364's merge was only applied when the profile
history was read. So each program was its own entry in the remembered games
(`seenGames`), its own key on the hide list, and its own playtime row
(`UserGameTime`), counted again in the playtime badges.

## Changed

- `dashboard/packages/core/src/game-identity.ts` (new): the built-in games
  list moved here from the desktop app (which now re-exports it), with every
  Fortnite program on it. `identifyGame` gives one key and one name per game:
  a listed game is its first program and its listed name, whichever program
  or name (alias included) it arrived as; an unlisted game is the one already
  remembered under the same name; a name somebody gave their own program is
  kept. `mergeSeenGames`, `mergeHiddenGames` and `isGameHidden` fold
  remembered games and hides the same way.
- Server (`reportGame`): every report is identified before anything is
  stored, so old desktop apps land on the same entry, live card and playtime
  row as new ones. A game is hidden when any program it was hidden under is.
  `rememberSeenGame` folds the remembered list and moves a hide with its game.
  The live cards (`activitiesFor`) and Recent activity read hides the same way.
- Settings screen: the remembered list is folded on read, and a hidden game
  no longer seen is named by the games list, not its program.
- Retroactive: `mergeDuplicateGames` (`presence-activity/game-merge.ts`), run
  at start from `instrumentation-node.ts`, folds every account's remembered
  games (newest time kept), moves its hides (any duplicate off keeps the
  merged game off) and merges playtime rows into one per game: the seconds of
  the rows folded in are added to the kept row and those rows are deleted in
  the same transaction, so no time is lost. Rows named after a folder ("bin")
  are merged only by a listed program, never by that name. Custom games are
  not touched. Runs once per version of the games list (`activity.gamesMergedFor`
  setting) and is idempotent.
- Desktop: the Fortnite anti-cheat builds and launcher are named "Fortnite" by
  the built-in list. The server fix needs no new desktop version.

## Verified

- Vitest: `packages/core/test/game-identity.test.ts`,
  `apps/web/test/presence/game-merge.test.ts`, the old-client payload cases in
  `apps/web/test/presence/activity-service.test.ts`, plus the presence,
  profile history, badge and activity page suites; desktop
  `test/main/game-detect.test.ts` and the rest of `test/main`.
- `tsc --noEmit` for the web app, `@polaris/core` and the desktop app.
- Not run against a real PostgreSQL: the merge's upsert and delete are
  asserted on the values passed, and the start-up run was not seen on a live
  install.

## If it happens again

Collect the entries' names and the `seenGames` / `UserGameTime` keys. A
program missing from `KNOWN_GAMES` goes on its game's `programs`; a folder
name goes into `GAME_ALIASES`. Changing the list re-runs the merge on the next
start.
