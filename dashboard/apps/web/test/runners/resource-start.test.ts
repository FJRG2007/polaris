import { beforeEach, describe, expect, it, vi } from "vitest";
import { vmStartScript } from "@polaris/core";

const composeUp = vi.hoisted(() => vi.fn());

vi.mock("@polaris/hostd-client", () => ({ HostdClient: class {} }));
vi.mock("@/lib/deploy/ports-hostd", () => ({
    HostdPorts: class {
        composeUp = composeUp;
    }
}));

const { LocalRunnerHost } = await import("@/lib/runners/local-runner-host");

async function start(priority: "low" | "normal") {
    const host = await LocalRunnerHost.open();
    await host.start({
        name: "polaris-ci-1",
        isolation: "container",
        release: { image: "runner" },
        jitConfig: "config",
        guard: "guard",
        secrets: {},
        limits: { cpus: 2, memoryMb: 4096 },
        priority,
        callback: { hosts: [], allow: [] }
    } as never);
}

const service = (call: number) => composeUp.mock.calls[call]?.[0].services[0];

beforeEach(() => composeUp.mockReset());

describe("starting a runner", () => {
    it("hands the daemon the limits and, at low priority, the weights", async () => {
        await start("low");
        expect(service(0)).toMatchObject({ cpus: 2, memoryMb: 4096, cpuShares: 2, blkioWeight: 10, oomScoreAdj: 500 });
    });

    it("sends no weights at normal priority", async () => {
        await start("normal");
        expect(service(0).cpuShares).toBeUndefined();
    });

    it("still starts on a host service that does not know the weights", async () => {
        composeUp.mockRejectedValueOnce(new Error("unknown field `cpuShares`"));
        await start("low");
        expect(composeUp).toHaveBeenCalledTimes(2);
        expect(service(1).cpuShares).toBeUndefined();
        expect(service(1).memoryMb).toBe(4096);
    });

    it("puts a low priority virtual machine behind the server's own work", () => {
        const script = (priority: "low" | "normal") =>
            vmStartScript({ name: "polaris-ci-1", alias: "a", priority, limits: { cpus: 2, memoryMb: 4096, diskGb: 80 } });
        expect(script("low")).toContain('renice -n 19 -p "${task##*/}"');
        expect(script("low")).toContain("limits.cpu=2 -c limits.memory=4096MiB");
        expect(script("normal")).not.toContain("renice");
    });
});
