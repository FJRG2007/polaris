/**
 * A map whose buttons and pressure plates are command blocks does nothing on a
 * server with them off, while the same map works in singleplayer. Every
 * prebuilt map, every Lucky Block Challenge world and the Lucky Block Race map
 * turn them on, and a server made from one of them before it did is given the
 * variable once by the walk every server gets.
 */

import { describe, expect, it } from "vitest";
import { findBlueprint } from "@polaris-app/game-servers/src/lib/minecraft/blueprints";
import { WORLD_MAPS } from "@polaris-app/game-servers/src/lib/minecraft/maps";
import {
    commandBlocksWanted,
    needsCommandBlockWrite
} from "@polaris-app/game-servers/src/lib/minecraft/blueprint-env";

/** Blueprints whose world carries command blocks. */
const WITH_COMMAND_BLOCKS = [
    "lucky-challenge-race",
    "lucky-challenge-pillars",
    "lucky-challenge-oneblock",
    "lucky-challenge-games",
    "lucky-race-manoj"
];

describe("command blocks on a map", () => {
    it("are on for every blueprint whose world runs on them", () => {
        for (const id of WITH_COMMAND_BLOCKS) expect(findBlueprint(id)?.env?.ENABLE_COMMAND_BLOCK, id).toBe("true");
    });

    it("are on for every prebuilt map", () => {
        for (const map of WORLD_MAPS) expect(map.env.ENABLE_COMMAND_BLOCK, map.id).toBe("true");
    });
});

describe("command blocks for a server made before its template asked", () => {
    it("are wanted for a blueprint or a map that runs on them", () => {
        for (const id of WITH_COMMAND_BLOCKS) expect(commandBlocksWanted(id, undefined), id).toBe(true);
        for (const map of WORLD_MAPS) expect(commandBlocksWanted("survival", map.id), map.id).toBe(true);
    });

    it("are left alone for a template that does not use them", () => {
        for (const id of ["survival", "creative", "skyblock", "bedwars", "parkour", "shrinking-world"])
            expect(commandBlocksWanted(id, undefined), id).toBe(false);
        expect(commandBlocksWanted(undefined, undefined)).toBe(false);
        expect(commandBlocksWanted("no-such-blueprint", "no-such-map")).toBe(false);
        expect(commandBlocksWanted(42, null)).toBe(false);
    });

    it("write the variable only when it is not already on", () => {
        expect(needsCommandBlockWrite(undefined)).toBe(true);
        expect(needsCommandBlockWrite("")).toBe(true);
        expect(needsCommandBlockWrite("false")).toBe(true);
        expect(needsCommandBlockWrite("true")).toBe(false);
        expect(needsCommandBlockWrite(" TRUE ")).toBe(false);
    });
});
