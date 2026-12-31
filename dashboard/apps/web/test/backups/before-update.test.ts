import { afterEach, beforeEach, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    target: { resourceId: "own", offsite: false } as { resourceId: string } | null,
    recent: null as { id: string } | null,
    run: (async () => ({ status: "available" })) as () => Promise<{ status: string }>,
    ran: [] as unknown[][]
}));

vi.mock("@polaris/db", () => ({
    prisma: { recoveryPoint: { findFirst: async () => world.recent } }
}));
vi.mock("@/lib/backups/own-protection", () => ({ prepareOwnCopy: async () => world.target }));
vi.mock("@/lib/backups/runs", () => ({ BackupRunningError: class extends Error {} }));
vi.mock("@/lib/backups/service", () => ({
    runBackup: (...args: unknown[]) => {
        world.ran.push(args);
        return world.run();
    }
}));

const { COPY_WAIT_MS, copyBeforeUpdate } = await import("@/lib/backups/before-update");

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    Object.assign(world, {
        target: { resourceId: "own" },
        recent: null,
        run: async () => ({ status: "available" }),
        ran: []
    });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("takes a copy that says it was for an update", async () => {
    expect(await copyBeforeUpdate()).toBe("copied");
    expect(world.ran).toEqual([["own", { trigger: "pre-upgrade" }]]);
});

it("does not take another when one was just taken", async () => {
    world.recent = { id: "point" };
    expect(await copyBeforeUpdate()).toBe("recent");
    expect(world.ran).toEqual([]);
});

it("lets the update go on when the copy fails, throws or has nobody to belong to", async () => {
    world.run = async () => ({ status: "failed" });
    expect(await copyBeforeUpdate()).toBe("failed");
    world.run = async () => {
        throw new Error("disk full");
    };
    expect(await copyBeforeUpdate()).toBe("failed");
    world.target = null;
    expect(await copyBeforeUpdate()).toBe("no-owner");
});

it("stops waiting for a slow copy after a minute", async () => {
    vi.useFakeTimers();
    world.run = () => new Promise(() => undefined);
    const waiting = copyBeforeUpdate();
    await vi.advanceTimersByTimeAsync(COPY_WAIT_MS);
    expect(await waiting).toBe("still-running");
});
