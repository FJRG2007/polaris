import { describe, expect, it, vi } from "vitest";

const findFirst = vi.fn(async () => ({ id: "newest" }));
const stopServerRun = vi.fn(async () => undefined);
const finishAgentRun = vi.fn(async () => true);
let load = 1;
vi.mock("@polaris/db", () => ({ prisma: { agentRun: { findFirst } } }));
vi.mock("@/lib/agents/agent-server-executor", () => ({ stopServerRun }));
vi.mock("@/lib/agents/agent-run-service", () => ({ finishAgentRun }));
vi.mock("node:os", () => ({
    availableParallelism: () => 16,
    loadavg: () => [load, load, load],
    freemem: () => 20 * 1024 ** 3,
    totalmem: () => 32 * 1024 ** 3
}));

const { machineHasRoom, relieveHost } = await import("@/lib/agents/run-admission");

describe("machineHasRoom", () => {
    it("always lets the first run through, however busy the machine", () => {
        load = 56;
        expect(machineHasRoom(0)).toBe(true);
    });

    it("holds the next run while the machine is busy and lets it through once it is not", () => {
        load = 14;
        expect(machineHasRoom(1)).toBe(false);
        load = 1;
        expect(machineHasRoom(1)).toBe(true);
    });

    it("holds a run once the memory budget is spent", () => {
        load = 1;
        expect(machineHasRoom(4)).toBe(false);
    });
});

describe("relieveHost", () => {
    it("stops the newest run only when the machine is drowning", async () => {
        load = 1;
        expect(await relieveHost()).toBe(0);
        load = 56;
        expect(await relieveHost()).toBe(1);
        expect(stopServerRun).toHaveBeenCalledWith("newest");
        expect(finishAgentRun).toHaveBeenCalledWith(
            "newest",
            expect.objectContaining({ state: "failed" })
        );
    });
});
