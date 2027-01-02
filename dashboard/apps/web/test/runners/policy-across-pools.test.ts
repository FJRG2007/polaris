import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    runnerPoolTarget: { findMany: vi.fn() },
    runnerRepoConfig: { upsert: vi.fn((input: unknown) => input) },
    $transaction: vi.fn(async (writes: unknown[]) => writes)
}));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/github-runners", () => ({ readRepoSafety: vi.fn() }));

const { setRepoPolicy } = await import("@/lib/runners/runner-repo-config");

const input = {
    poolIds: ["p1", "p2"],
    key: "a/b",
    events: ["push" as const],
    allowForks: false,
    allowPublic: false,
    secrets: true
};

beforeEach(() => vi.clearAllMocks());

describe("one policy for every pool serving a repository", () => {
    it("writes them all in one transaction, and records each", async () => {
        db.runnerPoolTarget.findMany.mockResolvedValue([{ poolId: "p1" }, { poolId: "p2" }]);
        await setRepoPolicy("me", input);
        expect(db.runnerPoolTarget.findMany.mock.calls[0]![0].where).toMatchObject({ pool: { ownerId: "me" } });
        expect(db.$transaction).toHaveBeenCalledOnce();
        expect(db.runnerRepoConfig.upsert).toHaveBeenCalledTimes(2);
        expect(audit.recordAudit).toHaveBeenCalledTimes(2);
    });

    it("writes nothing when one of them is not the owner's or does not serve it", async () => {
        db.runnerPoolTarget.findMany.mockResolvedValue([{ poolId: "p1" }]);
        await expect(setRepoPolicy("me", input)).rejects.toThrow("does not serve");
        expect(db.$transaction).not.toHaveBeenCalled();
    });
});
