/**
 * Shrinking world: the border grows from 0,0, so the spawn is moved there once,
 * from the walk every running server already gets, or a first join lands outside
 * the border and dies.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { findBlueprint } from "@polaris-app/game-servers/src/lib/minecraft/blueprints";
import * as shrinking from "@polaris-app/game-servers/src/lib/minecraft/shrinking-world";

let install = { config: "{}" };
let said: string[] = [];
let sent: string[][] = [];
let running = true;
let spawnAnswer: string | (() => never) = "Set the world spawn point to 0, 72, 0 [0.0]";

vi.mock("@/lib/apps/install-config", async (importOriginal) => {
    const real = await importOriginal<typeof import("@/lib/apps/install-config")>();
    return {
        ...real,
        patchInstallConfig: async (_id: string, patch: Record<string, unknown>) => {
            install = { config: JSON.stringify({ ...JSON.parse(install.config), ...patch }) };
        }
    };
});

vi.mock("@polaris-app/game-servers/src/lib/minecraft/service", () => ({
    withServerContainer: async (
        _ownerId: string,
        _installedAppId: string,
        work: (server: unknown) => Promise<unknown>
    ) =>
        work({
            running,
            edition: "java",
            run: async () => ({ code: 0, stdout: "", stderr: "" }),
            say: async ([line]: string[]) => {
                said.push(line ?? "");
                if (line !== shrinking.SET_WORLD_SPAWN) return "";
                if (typeof spawnAnswer === "function") spawnAnswer();
                return spawnAnswer;
            },
            sayAll: async (lines: string[]) => {
                sent.push(lines);
            }
        })
}));

const { applyShrinkingWorldSpawn } =
    await import("@polaris-app/game-servers/src/lib/minecraft/shrinking-world-service");

const stored = () => JSON.parse(install.config) as Record<string, unknown>;
const apply = () => applyShrinkingWorldSpawn("owner", "install", install.config);

beforeEach(() => {
    install = { config: JSON.stringify({ blueprintId: shrinking.SHRINKING_WORLD_BLUEPRINT }) };
    said = [];
    sent = [];
    running = true;
    spawnAnswer = "Set the world spawn point to 0, 72, 0 [0.0]";
});

describe("the Shrinking world blueprint", () => {
    it("keeps its id", () => {
        expect(findBlueprint(shrinking.SHRINKING_WORLD_BLUEPRINT)).toBeDefined();
    });
});

describe("the spawn lines", () => {
    it("loads the center before reading its surface, and only sets it while loaded", () => {
        expect(shrinking.LOAD_CENTER).toContain("forceload add 0 0");
        expect(shrinking.SET_WORLD_SPAWN).toContain("if loaded 0 0 0");
        expect(shrinking.SET_WORLD_SPAWN).toContain("positioned over motion_blocking_no_leaves");
        expect(shrinking.SET_WORLD_SPAWN).toMatch(/setworldspawn ~ ~ ~$/);
    });

    it("zeroes both respawn radius rules, leaves players' own spawns alone and lets the chunk go", () => {
        const lines = shrinking.followUpLines();
        expect(lines.some((line) => line.includes("spawnpoint"))).toBe(false);
        expect(lines).toContain("gamerule spawnRadius 0");
        expect(lines).toContain("gamerule respawn_radius 0");
        expect(lines.at(-1)).toBe(shrinking.RELEASE_CENTER);
    });

    it("reads only a moved spawn as done", () => {
        expect(shrinking.spawnWasSet("Set the world spawn point to 0, 72, 0 [0.0]")).toBe(true);
        expect(shrinking.spawnWasSet("Test failed")).toBe(false);
        expect(shrinking.spawnWasSet("")).toBe(false);
        expect(shrinking.spawnWasSet(null)).toBe(false);
    });
});

describe("moving the spawn on a running server", () => {
    it("sets it once and records it", async () => {
        await apply();
        expect(said).toEqual([shrinking.LOAD_CENTER, shrinking.SET_WORLD_SPAWN]);
        expect(sent).toEqual([shrinking.followUpLines()]);
        expect(stored()[shrinking.SPAWN_READY_KEY]).toBe(true);

        said = [];
        await apply();
        expect(said).toEqual([]);
    });

    it("counts a chunk not loaded yet as a try and leaves the rest", async () => {
        spawnAnswer = "Test failed";
        await apply();
        expect(sent).toEqual([]);
        expect(stored()[shrinking.SPAWN_READY_KEY]).toBeUndefined();
        expect(stored()[shrinking.SPAWN_TRIES_KEY]).toBe(1);
    });

    it("does not count a server that is not answering yet", async () => {
        spawnAnswer = () => {
            throw new Error("not ready");
        };
        await apply();
        expect(stored()[shrinking.SPAWN_TRIES_KEY]).toBeUndefined();
    });

    it("waits for a stopped server without a try", async () => {
        running = false;
        await apply();
        expect(said).toEqual([]);
        expect(stored()[shrinking.SPAWN_TRIES_KEY]).toBeUndefined();
    });

    it("gives up after the last try", async () => {
        install = {
            config: JSON.stringify({
                blueprintId: shrinking.SHRINKING_WORLD_BLUEPRINT,
                [shrinking.SPAWN_TRIES_KEY]: shrinking.MAX_TRIES
            })
        };
        await apply();
        expect(said).toEqual([]);
    });

    it("leaves every other blueprint alone", async () => {
        install = { config: JSON.stringify({ blueprintId: "luckyrace" }) };
        await apply();
        expect(said).toEqual([]);
        expect(stored()[shrinking.SPAWN_READY_KEY]).toBeUndefined();
    });
});
