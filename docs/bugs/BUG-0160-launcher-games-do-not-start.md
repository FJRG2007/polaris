# BUG-0160: Enter on a game in the launcher did nothing

- Area: Desktop / launcher
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: Alt+Space, "Fortnite", Enter - nothing; Steam
  games and most store games the same)

## Seen

Pressing Enter on a store game in the launcher (Alt+Space) put the launcher
away and nothing started. No message either. Packaged (Store/Xbox) apps did
start.

## Cause

Traced on the reporting machine (desktop 0.1.152):

- The row was listed correctly. Fortnite's entry in `launcher-index.json` has
  the Epic launch link Playnite and Heroic use,
  `com.epicgames.launcher://apps/<CatalogNamespace>%3A<CatalogItemId>%3A<AppName>?action=launch&silent=true`,
  it passes `isVettedLaunchUri`, and the scheme is registered
  (`HKCR\com.epicgames.launcher\shell\open\command`).
- Enter reached `openListedApp`, which started the link with
  `shell.openExternal` inside Polaris's own process, and a program with its
  arguments (Rockstar's `Launcher.exe -launchTitleInFolder`, a GOG game) as
  Polaris's own child. Every Polaris process on that machine runs inside a job
  object (checked with `IsProcessInJob`; Explorer is not in one), so whatever
  it starts is in that job too.
- A store's launcher started that way is a messenger: `steam.exe`,
  `EpicGamesLauncher.exe` and a browser hand the request to the copy already
  running and exit. From inside the job it does not get there - the same
  thing BUG-0020 recorded for Brave, whose messenger exits with code 1 when
  Polaris starts it. Packaged apps were the exception because they were
  already started through `explorer.exe shell:AppsFolder\...`, outside the
  job.
- Every failure was swallowed: `shell.openExternal(...).catch(() => undefined)`,
  and the launcher was already hidden, so nothing was ever said.

Not proven: which limit of that job stops the messenger (reading a job's
limits from outside needs elevation). Not exercised: a real start of Steam
or Epic from the fixed build on that machine.

## Fix

- `startListedApp` (`clients/desktop/src/main/launcher-apps.ts`) starts every
  row through the desktop's Explorer (`shellStart` in `default-browser.ts`),
  outside Polaris's process tree, the way a double-click would: a store's
  launch link (Steam, Epic, Ubisoft), a packaged app, a Start menu shortcut,
  and a program with arguments, handed over as a shortcut that carries the
  arguments and working folder (`shell.writeShortcutLink`, kept in the app's
  own folder under `launch\`). Explorer refusing a target (a comma in it, no
  Explorer, not Windows) falls back to the old in-process start.
- A start that cannot happen is said, never swallowed: the launcher shows a
  system notice "<game> didn't open" with the reason - its store is not
  installed (scheme not registered), the program is gone, or Polaris could
  not start it.

Tests: `test/main/launcher-start.test.ts` (every row kind, the store-missing
and program-gone sentences, the fallbacks, a link this module did not make)
and `test/main/launcher-game-rows.test.ts` (Enter through the real `run`
handler reaches the start and its failure reaches a notice).
