/**
 * The Updates screen says when this deployment was last updated.
 *
 * Nothing used to record the moment an update landed, so the screen could only
 * show which build was running. Pinned:
 *
 * - the first boot of a build notes when it started serving; a plain restart of
 *   the same build keeps that date, and a different build replaces it and names
 *   the one it replaced;
 * - the first build to keep the row (an install that predates it) does not
 *   guess the build before it, unless an earlier recorded install names it;
 * - the build date is the compiled output's own stamp, else the registry's date
 *   for the published image only when that image is this build;
 * - a build with no commit reference has nothing to date and writes nothing.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    },
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((settings.get(key) ?? null) !== expected) return false;
        settings.set(key, value);
        return true;
    }
}));
vi.mock("@/lib/update-changelog", () => ({ updateChangelog: vi.fn() }));

const { noteRunningBuild, runningBuild, builtAt, resetRunningBuild } = await import("@/lib/update-running");

const OLD = `aaaaaaa${"1".repeat(33)}`;
const NOW = `bbbbbbb${"2".repeat(33)}`;
const BOOT = new Date("2026-11-30T08:15:00.000Z");
const LATER = new Date("2026-12-01T10:00:00.000Z");

let dir: string | null = null;

beforeEach(() => {
    settings.clear();
    resetRunningBuild();
});
afterEach(async () => {
    vi.restoreAllMocks();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
});

describe("noting the running build", () => {
    it("records the first boot of a build with no guess at the one before it", async () => {
        const row = await noteRunningBuild(NOW, BOOT);
        expect(row).toEqual({ sha: NOW, since: BOOT.toISOString(), from: null });
    });

    it("keeps the date across a restart of the same build", async () => {
        await noteRunningBuild(NOW, BOOT);
        const row = await noteRunningBuild(NOW, LATER);
        expect(row?.since).toBe(BOOT.toISOString());
    });

    it("moves on to a new build and names the one it replaced", async () => {
        await noteRunningBuild(OLD, BOOT);
        const row = await noteRunningBuild(NOW, LATER);
        expect(row).toEqual({ sha: NOW, since: LATER.toISOString(), from: OLD });
    });

    it("writes nothing for a build with no commit reference", async () => {
        expect(await noteRunningBuild("", BOOT)).toBeNull();
        expect(await runningBuild("")).toEqual({ since: null, from: null, builtAt: null });
        expect(settings.size).toBe(0);
    });

    it("reads a damaged row as none rather than trusting it", async () => {
        settings.set("updates.runningBuild", "{not json");
        const row = await noteRunningBuild(NOW, BOOT);
        expect(row).toEqual({ sha: NOW, since: BOOT.toISOString(), from: null });
    });
});

describe("what the screen is told", () => {
    it("names the build before from an install recorded earlier when the row cannot", async () => {
        settings.set("updates.lastInstalled", `${OLD} ${NOW} 2026-11-29T00:00:00.000Z`);
        await noteRunningBuild(NOW, BOOT);
        const running = await runningBuild(NOW);
        expect(running.since).toBe(BOOT.toISOString());
        expect(running.from).toBe("aaaaaaa");
    });

    it("dates the build by the published image only when it is this build", async () => {
        vi.spyOn(process, "cwd").mockReturnValue(join(tmpdir(), "polaris-no-build-here"));
        const at = "2026-11-28T12:00:00.000Z";
        expect((await runningBuild(NOW, { sha: "bbbbbbb", at })).builtAt).toBe(at);
        resetRunningBuild();
        expect((await runningBuild(NOW, { sha: "ccccccc", at })).builtAt).toBeNull();
    });

    it("reads the build date from the compiled output's stamp", async () => {
        dir = await mkdtemp(join(tmpdir(), "polaris-build-"));
        await mkdir(join(dir, ".next"));
        const stamp = join(dir, ".next", "BUILD_ID");
        await writeFile(stamp, "abc");
        const when = new Date("2026-11-27T09:30:00.000Z");
        await utimes(stamp, when, when);
        expect(await builtAt(dir)).toBe(when.toISOString());
        expect(await builtAt(join(dir, "missing"))).toBeNull();
    });
});
