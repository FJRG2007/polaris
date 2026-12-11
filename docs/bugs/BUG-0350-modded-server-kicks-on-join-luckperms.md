# BUG-0350: a modded server kicks every player on join (LuckPerms)

- **Area:** game servers (Minecraft)
- **Reported:** 2026-12-08

## Symptom

A NeoForge 1.21.1 server, and a server on a Modrinth modpack, disconnected every
player as soon as they joined. The same server's Mods tab on a `TYPE=MODRINTH`
modpack said the server could not load mods, and the Lucky Block Challenge race
map's buttons and pressure plates did nothing.

## Cause

1. Every new server was seeded with `MODRINTH_PROJECTS=coreprotect?,luckperms?`,
   whatever its software. On a mod loader the image resolves those to the mod
   builds, and LuckPerms' NeoForge build kicks every player on 1.21.1. Upstream:
   LuckPerms issues #3963, #4048 and #4235; the fix (b18717e) targeted 1.21.2+, and
   #4235 reports 5.4.140 and 5.4.150 still kicking on NeoForge 1.21.1 (closed
   2026-08-05). The seed was also kept when a blueprint installed a modpack and when
   the settings were saved.
2. The Mods tab took the loader only from `TYPE`, which a modpack does not carry.
3. The Lucky Block Challenge blueprints did not set `ENABLE_COMMAND_BLOCK`, so the
   image's default (off) applied.

## Fix

1. The seed is stripped on mod loader and modpack types at deploy (retroactive on
   the next start), at blueprint install and on settings save. Projects somebody
   added, and a LuckPerms somebody chose, stay. `CUSTOM` is left alone.
2. The pack's loader is read from `/data/.modrinth-modpack-manifest.json`, which
   the image writes after installing a Modrinth pack
   (https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/mod-platforms/modrinth-modpacks/).
   With no loader named, mods are listed, added and removed across every loader.
3. The Lucky Block Challenge blueprints set `ENABLE_COMMAND_BLOCK=true` at install
   and on "start over"; prebuilt maps already did.

## Not covered

Servers already created from a Lucky Block Challenge blueprint keep the value they
have: an install-time `false` cannot be told apart from one the operator chose.

## Tests

`minecraft-runtime`, `game-join-guard`, `minecraft-modpack-loader`,
`game-blueprint-command-blocks` in `dashboard/apps/web/test/apps/`.
