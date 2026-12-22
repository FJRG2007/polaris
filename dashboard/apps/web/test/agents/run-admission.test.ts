import { beforeEach, describe, expect, it, vi } from "vitest";

const count = vi.fn<() => Promise<number>>();
const findUnique = vi.fn(async () => ({ state: "queued" }));
const findFirst = vi.fn(async () => ({ id: "newest" }));
const stopServerRun = vi.fn(async () => undefined);
const finishAgentRun = vi.fn(async () => true);
let load = 1;
vi.mock("@polaris/db", () => ({ prisma: { agentRun: { count, findUnique, findFirst } } }));
vi.mock("@/lib/agents/agent-server-executor", () => ({ stopServerRun }));
vi.mock("@/lib/agents/agent-run-service", () => ({ finishAgentRun }));
vi.mock("node:os", () => ({
    availableParallelism: () => 16,
    loadavg: () => [load, load, load],
    freemem: () => 20 * 1024 ** 3,
    totalmem: () => 32 * 1024 ** 3
}));

const { admitRun, relieveHost } = await import("@/lib/agents/run-admission");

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

describe("relieveHost", () => {
    it("stops the newest run only when the machine is drowning", async () => {
        load = 1;
        expect(await relieveHost()).toBe(0);
        load = 56;
        expect(await relieveHost()).toBe(1);
        expect(stopServerRun).toHaveBeenCalledWith("newest");
        expect(finishAgentRun).toHaveBeenCalledWith("newest", expect.objectContaining({ state: "failed" }));
    });
});
