/** Nothing rented is left billing: what the sweep destroys and what it keeps. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ runnerJob: { findMany: vi.fn(), updateMany: vi.fn() } }));
const compute = vi.hoisted(() => ({ list: vi.fn(), destroy: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k".repeat(64) }) }));
vi.mock("@/lib/app-extensions/registry", () => ({ appRunnerCompute: async () => compute }));

const { sweepCloudBackend, cloudTag } = await import("@/lib/runners/backends/cloud");

const NOW = Date.UTC(2026, 0, 15);
const config = { region: "fsn1", size: "", maxVms: 2, lifetimeMinutes: 60, spendCap: 10 };
const backend = { id: "b", ownerId: "o", cloudAccountId: "acct", config };
const row = (name: string, state: string, minutesAgo: number) => ({
    id: name,
    name,
    state,
    startedAt: new Date(NOW - minutesAgo * 60_000),
    vmRegion: "fsn1",
    backendId: "b",
    backend: { config }
});
const machine = (name: string) => ({ id: `vm-${name}`, name, region: "fsn1" });

beforeEach(() => {
    vi.resetAllMocks();
    compute.destroy.mockResolvedValue(undefined);
});

describe("the sweep of rented machines", () => {
    it("keeps a live job's machine and destroys orphans and ones past their lifetime", async () => {
        const rows = [row("live", "busy", 5), row("old", "busy", 90), row("done", "finished", 5)];
        db.runnerJob.findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.slice(0, 2));
        compute.list.mockResolvedValue(["live", "old", "done", "lost"].map(machine));
        await expect(sweepCloudBackend(backend, false, NOW)).resolves.toBe(true);
        expect(compute.list).toHaveBeenCalledWith("acct", cloudTag(), ["fsn1"]);
        expect(compute.destroy.mock.calls.map((call) => call[1].id)).toEqual(["vm-old", "vm-done", "vm-lost"]);
        expect(db.runnerJob.updateMany.mock.calls[0]![0].where.id.in).toEqual(["old", "done"]);
    });

    it("leaves a row open when the provider refuses to destroy its machine", async () => {
        db.runnerJob.findMany.mockResolvedValueOnce([row("done", "finished", 5)]).mockResolvedValueOnce([]);
        compute.list.mockResolvedValue([machine("done")]);
        compute.destroy.mockRejectedValue(new Error("unavailable"));
        await expect(sweepCloudBackend(backend, false, NOW)).resolves.toBe(false);
        expect(db.runnerJob.updateMany).not.toHaveBeenCalled();
    });

    it("destroys live machines too when the account is being removed", async () => {
        const rows = [row("live", "busy", 5)];
        db.runnerJob.findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows);
        compute.list.mockResolvedValue([machine("live")]);
        await sweepCloudBackend(backend, true, NOW);
        expect(compute.destroy).toHaveBeenCalledOnce();
    });
});
