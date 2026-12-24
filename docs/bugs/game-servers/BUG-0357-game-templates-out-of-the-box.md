# BUG-0357: A server made from a command-block map sat there doing nothing

- Area: Game servers (Minecraft)
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/game-servers/src/lib/minecraft/blueprints.ts`, `dashboard/apps/game-servers/src/lib/minecraft/blueprint-env.ts`, `dashboard/apps/game-servers/src/lib/minecraft/blueprint-env-service.ts`, `dashboard/apps/game-servers/src/lib/games-service.ts`

## What happened

A server made from the Lucky Block Race (ManojTheReaper) blueprint started,
players joined, and nothing in the world worked: no countdown, no teleport into
the lanes, no scoreboard. The same world works in singleplayer. Servers made
from a prebuilt map or a Lucky Block Challenge world before those templates
turned command blocks on had the same problem.

## Cause

- The server image starts with `enable-command-block=false`. Singleplayer has
  no such switch, so a world driven by command blocks works there and does
  nothing on a server.
- The Lucky Block Race blueprint did not set `ENABLE_COMMAND_BLOCK`, although
  its world's region files carry command blocks and chain command blocks.
- The prebuilt maps and the Lucky Block Challenge worlds do set it, but only
  when a server is created; a server created before that kept them off, and
  nothing ever went back to it.

## What was changed

- Lucky Block Race (ManojTheReaper) sets `ENABLE_COMMAND_BLOCK`, plus `PVP` and
  `SPAWN_PROTECTION=0` for its lanes and arena.
- `commandBlocksWanted` (`blueprint-env.ts`) says whether the blueprint or map
  a server was made from runs on command blocks, read off the template's own
  env, so a template that turns them on later is covered with no list to keep.
- The walk every server already gets (`games-service.ts`) calls
  `applyCommandBlocks` (`blueprint-env-service.ts`): for a server that wants
  command blocks and has them off, the stored variable is set to `true` once
  and the install is marked `commandBlocksApplied`. The server is never
  restarted for it; the value reaches the game the next time the server is
  started. After the marker is set, an operator who turns command blocks off
  keeps them off.

## Verified

- `test/apps/game-blueprint-command-blocks.test.ts`: every blueprint whose
  world runs on command blocks and every prebuilt map sets the variable;
  `commandBlocksWanted` is true for those and false for survival, creative,
  skyblock, bedwars, parkour, shrinking world, unknown ids and non-strings;
  the variable is written only when it is not already on.
- Every plugin a blueprint seeds was checked live against Modrinth with the
  existing version logic (`commonVersions`) for its software and pinned release.

## Not verified

- Not exercised against a live Minecraft server or container; no full test
  suite or full typecheck was run locally.

## If it happens again

Note which blueprint or map the server was made from, the value of
`ENABLE_COMMAND_BLOCK` in its variables, and whether the server was started
again after the variable was set.
