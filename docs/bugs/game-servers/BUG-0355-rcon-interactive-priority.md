# BUG-0355: A bag read waited behind a whole scheduled pass and said the player was away

- Area: Game servers (Minecraft)
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/game-servers/src/lib/turns.ts`, `dashboard/apps/game-servers/src/lib/minecraft/rcon-turn.ts`, `dashboard/apps/game-servers/src/lib/minecraft/service.ts`, `dashboard/apps/game-servers/src/lib/games-jobs.ts`, `dashboard/apps/game-servers/src/lib/minecraft/inventory-service.ts`

## What happened

Opening a player's bag, or asking the assistant what a player carries, while a
scheduled pass (a seasonal pass, a world build) was running on the same server
took a long time and then showed an old copy of the bag with "not on the
server", for a player who was online.

## Cause

- Every RCON command Polaris sends to one server waits for the one before it,
  because the game answers all RCON connections out of one shared buffer. That
  queue was strictly first come, first served (`inRconTurn` in `rcon-turn.ts`).
- A scheduled pass sent its commands through the batch session as one turn:
  hundreds of probe lines held the server's queue for the whole pass.
- A bag read queued behind it timed out, and the inventory read caught the
  timeout and silently fell back to the copy it had kept, which the screen
  presents as the player not being on the server.

## What was changed

- Turns per server have two lanes (`priorityTurns` in `turns.ts`). Whatever
  runs inside `inBackground` queues behind what a person or the assistant
  asked for; a running turn is never cut, and one turn still runs at a time.
  Background work is never starved: after four interactive turns in a row a
  waiting background turn goes next.
- Every scheduled job runs inside `inBackground` (`gameJobTable` in
  `games-jobs.ts`), so the loops it starts inherit the background priority.
- The batch session sends in turns of 16 lines (`overSessionSlices` in
  `service.ts`), so an interactive turn waits for at most one slice.
- `inRconTurn` binds the work to the caller's async context, so a turn started
  after a background turn finished keeps its own caller's priority instead of
  inheriting the background one.
- A bag read that timed out still shows the kept copy, now marked `busy`: the
  screen says the server was too busy to answer and to read the bag again in a
  moment (en-US and es-ES), and the assistant tool says the same and returns
  `busy: true`.
- Game servers app 0.1.3.

## Verified

- `test/apps/minecraft-rcon-turn.test.ts`: an interactive turn runs before
  background turns queued earlier without cutting the running one; a stream of
  interactive turns lets a background turn through within the burst; a turn a
  background job starts later keeps the background priority; an interactive
  turn started from a timer after a background turn keeps interactive priority
  (failed without the context binding, passes with it).
- Related suites pass with `--maxWorkers=1`: `minecraft-rcon-turn`,
  `game-jobs-hung-server`, `game-inventory-player-read`,
  `game-inventory-editor`, `game-inventory-editor-join`,
  `mcp/app-tools-places-games`, `cron/route-jobs` (7 files, 308 tests).

## Not verified

- Not exercised against a live Minecraft server or container; no full test
  suite or full typecheck was run locally.

## If it happens again

Note which scheduled job was running at the time, whether the bag showed the
busy note or "not on the server", and how long the read took.
