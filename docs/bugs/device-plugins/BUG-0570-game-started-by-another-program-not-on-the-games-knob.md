# BUG-0570: A game that starts from another program is not put on the Games knob

- Area: Device plugins; Hercules Stream 100
- Status: Fixed, not exercised on the device
- Reported: 2027-01-02 (owner)
- Where: `clients/desktop/src/main/game-detect.ts` (`matchGames`, `GameWatcher.runningPrograms`)

## Seen

PAYDAY 3, installed from Epic Games, was running and the plugin offered
`PAYDAY3-Win64-Shipping` under "Add" instead of counting it as a game.

## Cause

The desktop app did know the game: Epic's new launcher lists it and its folder.
But the game is two programs. `PAYDAY3.exe` only starts
`PAYDAY3-Win64-Shipping.exe`, which is the one with the window and the sound.
The app keeps one program per game and told the plugin only that one, so the
program actually playing sound matched no game unless its window happened to be
in front at that look. Games made with the same engine usually start this way.

## Fix

The watcher keeps every program that belongs to a running game and gives them
all to the plugins. What is reported as being played is unchanged: one game.

## Checked

- `test/main/game-detect.test.ts` with the two programs and folders of this game.
- Not checked with the device on a released desktop app.
