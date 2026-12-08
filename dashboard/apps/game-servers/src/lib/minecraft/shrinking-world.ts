/**
 * Shrinking world: where a player arrives.
 *
 * The blueprint's plugin (DynamicWorldBorder) centers the border on 0,0 when it
 * loads and starts it one block wide, growing from there. The world's own spawn
 * is wherever generation put it, usually well away from 0,0, and players arrive
 * anywhere within the respawn radius around it - so a first join landed outside
 * the border and died of it. Moving the world spawn to the surface at 0,0 and
 * setting the radius to 0 puts every first join and every respawn inside.
 *
 * The surface is read from the heightmap, which reads the bottom of the world
 * for a chunk that is not loaded. So the chunk is force-loaded first and the
 * spawn is only set where the game says it is loaded (`if loaded`); a pass that
 * finds it not loaded yet leaves it to the next one, the chunk loaded by then.
 *
 * Pure: the lines and how to read the answer. Reaching a server is the service
 * (`shrinking-world-service.ts`).
 */

/** The blueprint this is for. */
export const SHRINKING_WORLD_BLUEPRINT = "shrinking-world";

/** Install config key set once the spawn has been moved. */
export const SPAWN_READY_KEY = "shrinkingWorldSpawnReady";

/** Install config key counting passes that tried and did not get there. */
export const SPAWN_TRIES_KEY = "shrinkingWorldSpawnTries";

/** Passes that try before a server that never takes it is left alone. */
export const MAX_TRIES = 10;

/** Whether the install was made from this blueprint. */
export function wantsCenteredSpawn(blueprintId: unknown): boolean {
    return blueprintId === SHRINKING_WORLD_BLUEPRINT;
}

/** Keeps the chunk at 0,0 loaded so its surface can be read. */
export const LOAD_CENTER = "execute in minecraft:overworld run forceload add 0 0";

/** Lets it go again once the spawn is set. */
export const RELEASE_CENTER = "execute in minecraft:overworld run forceload remove 0 0";

/** The first free block above the ground at 0,0, only while it is loaded. */
const AT_SURFACE =
    "execute in minecraft:overworld if loaded 0 0 0 positioned 0 0 0 positioned over motion_blocking_no_leaves run";

/** Moves the world spawn to the surface at 0,0. Fails while the chunk is not loaded. */
export const SET_WORLD_SPAWN = `${AT_SURFACE} setworldspawn ~ ~ ~`;

/**
 * The rest, once the world spawn is in place: a respawn radius of 0. The rule
 * was renamed in 1.21.11, so both names go; the one a server does not know is
 * one failed line. No player's own spawn is touched: one without a bed already
 * follows the world spawn, and one with a bed in a game under way keeps it.
 */
export function followUpLines(): string[] {
    return [
        "gamerule spawnRadius 0",
        "gamerule respawn_radius 0",
        RELEASE_CENTER
    ];
}

/** Whether `setworldspawn` said it moved the spawn. */
export function spawnWasSet(answer: string | null): boolean {
    return answer !== null && /set the world spawn/i.test(answer);
}
