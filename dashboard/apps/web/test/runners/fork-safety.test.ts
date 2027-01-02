import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    runnerPool: { findMany: vi.fn() },
    runnerRepoConfig: { findMany: vi.fn() },
    runnerJob: { findMany: vi.fn() }
}));
const rules = vi.hoisted(() => ({ policyFor: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/runners/runner-repo-config", () => rules);

const { machinesRefuseForks } = await import("@/lib/runners/fork-safety");

const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 10, minute));

beforeEach(() => {
    db.runnerPool.findMany.mockResolvedValue([{ id: "pool", targets: [{ key: "acme/app" }] }]);
    db.runnerRepoConfig.findMany.mockResolvedValue([{ poolId: "pool", key: "acme/app", updatedAt: at(5) }]);
    db.runnerJob.findMany.mockResolvedValue([]);
    rules.policyFor.mockResolvedValue({ events: ["pull_request"], allowForks: false });
});

describe("whether the owner's machines turn forks away", () => {
    it("says yes when the rules refuse them and every runner has those rules", async () => {
        db.runnerJob.findMany.mockResolvedValue([{ poolId: "pool", targetRepo: "app", startedAt: at(9) }]);
        expect(await machinesRefuseForks("acme", "app")).toBe(true);
    });

    it("says no while a pool accepts them", async () => {
        rules.policyFor.mockResolvedValue({ events: ["pull_request"], allowForks: true });
        expect(await machinesRefuseForks("acme", "app")).toBe(false);
    });

    it("says no while a runner started before the rules changed is waiting", async () => {
        db.runnerJob.findMany.mockResolvedValue([{ poolId: "pool", targetRepo: "app", startedAt: at(1) }]);
        expect(await machinesRefuseForks("acme", "app")).toBe(false);
    });
});
