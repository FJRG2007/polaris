import { beforeEach, describe, expect, it, vi } from "vitest";

const count = vi.fn<() => Promise<number>>();
const findUnique = vi.fn(async () => ({ state: "queued" }));
vi.mock("@polaris/db", () => ({ prisma: { agentRun: { count, findUnique } } }));
vi.mock("node:os", () => ({
    availableParallelism: () => 16,
    loadavg: () => [1, 1, 1],
    freemem: () => 20 * 1024 ** 3,
    totalmem: () => 32 * 1024 ** 3
}));

const { admitRun } = await import("@/lib/agents/run-admission");

describe("admitRun", () => {
    beforeEach(() => vi.useFakeTimers());

    it("holds a run while the machine is full and starts it when one ends", async () => {
        const start = vi.fn(async () => undefined);
        count.mockResolvedValue(4);
        await admitRun("run", start, vi.fn());
        await vi.advanceTimersByTimeAsync(60_000);
        expect(start).not.toHaveBeenCalled();
        count.mockResolvedValue(0);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(start).toHaveBeenCalledTimes(1);
    });
});
