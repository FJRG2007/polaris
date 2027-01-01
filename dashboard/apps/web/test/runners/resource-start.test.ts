import { beforeEach, describe, expect, it, vi } from "vitest";
import { vmStartScript } from "@polaris/core";

const composeUp = vi.hoisted(() => vi.fn());
const printed = vi.hoisted(() => ({ chunks: [] as string[] }));

vi.mock("@polaris/hostd-client", () => ({ HostdClient: class {} }));
vi.mock("@/lib/deploy/ports-hostd", () => ({
    HostdPorts: class {
        composeUp = composeUp;
        composeDown = async () => undefined;
        logs = async (_ref: string, onData: (chunk: Buffer) => void) => {
            for (const chunk of printed.chunks) onData(Buffer.from(chunk));
        };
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

describe("what a runner was given", () => {
    const runner = { isolation: "container", handle: "polaris-ci-1" } as const;
    const noise = Array.from({ length: 400 }, (_, line) => `[RUNNER INFO] line ${line} ${"x".repeat(200)}\n`);
    const record = '::polaris-job::{"workflow":"Dashboard CI","job":"web-tests","ref":"fix/thing","sha":"abc1234"}\n';

    it("finds the record however much was printed after it, even cut in two", async () => {
        printed.chunks = ["starting\n", record.slice(0, 30), record.slice(30), ...noise, "the last line\n"];
        const host = await LocalRunnerHost.open();
        expect(await host.facts("polaris-ci-1", runner)).toMatchObject({ workflow: "Dashboard CI", ref: "fix/thing" });
        const remains = await host.reap("polaris-ci-1", runner);
        expect(remains.facts).toMatchObject({ job: "web-tests", sha: "abc1234" });
        expect(remains.log.endsWith("the last line")).toBe(true);
        expect(remains.log.length).toBeLessThanOrEqual(2000);
    });

    it("says nothing for a runner that was never given a job", async () => {
        printed.chunks = noise;
        const host = await LocalRunnerHost.open();
        expect(await host.facts("polaris-ci-1", runner)).toBeNull();
    });
});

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
