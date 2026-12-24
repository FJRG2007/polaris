# BUG-0353: A Shrinking world server kills every player on their first join

- Area: Game servers
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/game-servers/src/lib/minecraft/shrinking-world.ts`, `dashboard/apps/game-servers/src/lib/minecraft/shrinking-world-service.ts`, `dashboard/apps/game-servers/src/lib/games-service.ts`, `dashboard/apps/game-servers/messages/*/games.json`

## What happened

A server made from the Shrinking world blueprint killed a player the moment
they first joined, and again on every respawn: they arrived outside the world
border and took its damage until they died.

## Cause

The blueprint's plugin (DynamicWorldBorder) centers the border on 0,0 and starts
it one block wide, growing it by 2 blocks every 1200 ticks. The world spawn is
wherever world generation put it, usually far from 0,0, and players arrive
anywhere within the respawn radius (10 by default) around it. Nothing moved the
spawn into the border, so a first join and every respawn landed outside it.

The blueprint's name and copy also described a border that moves around to keep
people from settling, which is not what the plugin does: it grows from the
center.

## What was changed

- The per-server walk in `games-service.ts`, which already runs the one-time
  setup for other blueprints (Lucky Race), now also runs
  `applyShrinkingWorldSpawn` for Shrinking world servers. Because the walk
  visits every running server, servers made before this fix get it too, with no
  manual step.
- On a running Java server it force-loads the chunk at 0,0, sets the world spawn
  to the surface there (`execute ... if loaded 0 0 0 positioned over
  motion_blocking_no_leaves run setworldspawn ~ ~ ~`), leaves every player's own
  spawn (a bed) alone, sets the respawn radius to 0 under both gamerule names
  (`spawnRadius` and `respawn_radius`, renamed in 1.21.11), and releases the
  chunk.
- It is recorded in the install config (`shrinkingWorldSpawnReady`) only once
  the game answers that the spawn moved. A server that is not taking commands
  yet is not counted; a chunk that is not loaded yet counts a try
  (`shrinkingWorldSpawnTries`), retried on a later pass, and a server that never
  takes it is left alone after 10 tries.
- The name, summary and setup copy now describe a border that starts tiny at
  the center and grows every minute, in en-US and es-ES. The blueprint id stays
  `shrinking-world`, so existing servers keep resolving.

## Verified

- `vitest run test/apps/game-shrinking-world.test.ts test/apps/game-lucky-race.test.ts --maxWorkers=1`:
  2 files, 21 tests pass. The new test covers the lines sent, how the answer is
  read, recording once, counting and not counting tries, giving up, and leaving
  other blueprints alone.
- A type check of the changed files and their imports reported no errors in
  them.

## Not verified

- No Minecraft container was exercised: the commands have not been run against
  a real server.
- `if loaded` and `positioned over` need Minecraft 1.19.4 or later.
- The answer check expects the English console text "Set the world spawn".
- The plugin's border center was taken from its configuration and behavior, not
  observed on a live server.

## If it happens again

Read the server's install config. `shrinkingWorldSpawnReady: true` means the
spawn was moved, so check whether the plugin's border center is still 0,0.
`shrinkingWorldSpawnTries` at 10 means the game never confirmed the spawn; run
the `setworldspawn` line from the server console and read its answer.
