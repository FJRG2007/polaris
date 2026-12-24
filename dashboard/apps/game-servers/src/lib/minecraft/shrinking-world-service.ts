/**
 * Putting a Shrinking world server's spawn inside its border
 * (`shrinking-world.ts`), from the walk every running server already gets.
 *
 * Reaches servers made before this existed as well as new ones, since the walk
 * visits them all. Recorded only once the game has said the spawn moved; a
 * server still starting, or a chunk not loaded yet, is tried again on the next
 * pass, and one that never takes it is given up on.
 */

import { host } from "@polaris/app-host";
import * as shrinking from "./shrinking-world";
import { BLUEPRINT_KEY } from "../games-create";
import { withServerContainer } from "./service";

const { patchInstallConfig, readInstallConfig } = host.appsInstallConfig;

export async function applyShrinkingWorldSpawn(
    ownerId: string,
    installedAppId: string,
    config: string | null
): Promise<void> {
    const stored = readInstallConfig(config);
    if (!shrinking.wantsCenteredSpawn(stored[BLUEPRINT_KEY])) return;
    if (stored[shrinking.SPAWN_READY_KEY] === true) return;
    const tries = Number(stored[shrinking.SPAWN_TRIES_KEY] ?? 0);
    if (tries >= shrinking.MAX_TRIES) return;
    const done = await withServerContainer(ownerId, installedAppId, async (server) => {
        if (!server.running || server.edition !== "java") return null;
        // No answer at all: the server is not taking commands yet, not a try.
        const loaded = await server.say([shrinking.LOAD_CENTER]).catch(() => null);
        if (loaded === null) return null;
        const answer = await server.say([shrinking.SET_WORLD_SPAWN]).catch(() => null);
        if (answer === null) return null;
        if (!shrinking.spawnWasSet(answer)) return false;
        await server.sayAll(shrinking.followUpLines());
        return true;
    });
    if (done === null) return;
    await patchInstallConfig(
        installedAppId,
        done
            ? { [shrinking.SPAWN_READY_KEY]: true, [shrinking.SPAWN_TRIES_KEY]: 0 }
            : { [shrinking.SPAWN_TRIES_KEY]: tries + 1 }
    );
}
