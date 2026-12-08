/**
 * A map whose buttons and pressure plates are command blocks does nothing on a
 * server with them off, while the same map works in singleplayer. Every
 * prebuilt map and every Lucky Block Challenge world turns them on.
 */

import { describe, expect, it } from "vitest";
import { findBlueprint } from "@polaris-app/game-servers/src/lib/minecraft/blueprints";
import { WORLD_MAPS } from "@polaris-app/game-servers/src/lib/minecraft/maps";

describe("command blocks on a map", () => {
    it("are on for every Lucky Block Challenge world", () => {
        for (const id of ["lucky-challenge-race", "lucky-challenge-pillars", "lucky-challenge-oneblock"])
            expect(findBlueprint(id)?.env?.ENABLE_COMMAND_BLOCK, id).toBe("true");
    });

    it("are on for every prebuilt map", () => {
        for (const map of WORLD_MAPS) expect(map.env.ENABLE_COMMAND_BLOCK, map.id).toBe("true");
    });
});
