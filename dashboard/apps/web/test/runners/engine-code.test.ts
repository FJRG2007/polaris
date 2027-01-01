/** The kept copies of commits: bounded when taken, and cleared away after. */

import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ dir: "", asked: 0 }));

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_DATA_DIR: world.dir }) }));
vi.mock("@/lib/runners/ci-repos", () => ({
    github: async () => {
        world.asked += 1;
        return new Response("0123456789");
    }
}));

const { CODE_LIMITS, keepCommit, pruneCode } = await import("@/lib/runners/engine/code-store");

const commit = (digit: string) => digit.repeat(40);

beforeEach(async () => {
    world.dir = await mkdtemp(join(tmpdir(), "polaris-code-"));
    world.asked = 0;
});
afterEach(() => rm(world.dir, { recursive: true, force: true }));

describe("keeping a commit", () => {
    it("downloads it once", async () => {
        const file = await keepCommit("acme/site", commit("a"));
        expect(await keepCommit("acme/site", commit("a"))).toBe(file);
        expect((await stat(file)).size).toBe(10);
        expect(world.asked).toBe(1);
    });

    it("leaves nothing behind when it is over the size, and refuses what is not a commit", async () => {
        await expect(keepCommit("acme/site", commit("a"), 5)).rejects.toThrow();
        const [folder] = await readdir(join(world.dir, "runner-code"));
        expect(await readdir(join(world.dir, "runner-code", folder!))).toEqual([]);
        await expect(keepCommit("acme/site", "../../etc")).rejects.toThrow();
    });
});

describe("clearing away", () => {
    it("drops the old, the ones over the count and a repository switched off", async () => {
        const old = await keepCommit("acme/site", commit("a"));
        const older = await keepCommit("acme/site", commit("b"));
        const fresh = await keepCommit("acme/site", commit("c"));
        const gone = await keepCommit("acme/gone", commit("d"));
        const now = Date.now();
        await utimes(old, new Date(now - 60_000), new Date(now - 60_000));
        await utimes(older, new Date(now - CODE_LIMITS.maxAgeMs - 1000), new Date(now - CODE_LIMITS.maxAgeMs - 1000));

        await pruneCode(["acme/site"], now, { ...CODE_LIMITS, perRepo: 1 });
        expect(await readdir(dirname(fresh))).toEqual([`${commit("c")}.tar.gz`]);
        await expect(stat(gone)).rejects.toThrow();
    });
});
