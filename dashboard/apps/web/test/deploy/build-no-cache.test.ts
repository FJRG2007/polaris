import { Readable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";

const daemon = vi.hoisted(() => ({ buildNoCache: true, buildLimits: true, asked: [] as unknown[] }));

vi.mock("@polaris/config", async (real) => ({
    ...(await real<object>()),
    getCapabilities: () => ({
        buildOptions: true,
        buildNoCache: daemon.buildNoCache,
        buildLimits: daemon.buildLimits
    })
}));
vi.mock("@polaris/hostd-client", () => ({
    HostdClient: class {
        async deployBuild(...args: unknown[]) {
            daemon.asked.push(args[5]);
            return Readable.from([]);
        }
    }
}));

const { BUILD_NO_CACHE_UNSUPPORTED, HostdPorts } = await import("@/lib/deploy/ports-hostd");
const request = (noCache?: boolean) => ({
    tag: "app:1",
    contextTar: Readable.from([Buffer.from("tar")]),
    ...(noCache ? { noCache } : {})
});

beforeEach(() => {
    daemon.buildNoCache = true;
    daemon.buildLimits = true;
    daemon.asked.length = 0;
});

it("asks for a build without the cache only when told to", async () => {
    await new HostdPorts().build(request(true));
    await new HostdPorts().build(request());
    expect(daemon.asked).toEqual([{ noCache: true }, {}]);
});

it("says why instead of quietly reusing the cache on a machine that cannot", async () => {
    daemon.buildNoCache = false;
    await expect(new HostdPorts().build(request(true))).rejects.toThrow(BUILD_NO_CACHE_UNSUPPORTED);
    expect(daemon.asked).toEqual([]);
});

it("sends a build's limits, and builds without them where they cannot be set", async () => {
    const limited = () => ({ ...request(), limits: { group: "app", cpus: 1.5, memoryMb: 512 } });
    let said = "";
    const keep = (chunk: Buffer) => void (said += chunk.toString());
    await new HostdPorts().build(limited(), keep);
    expect(said).toBe("");
    daemon.buildLimits = false;
    await new HostdPorts().build(limited(), keep);
    expect(daemon.asked).toEqual([{ limits: "app:150:512" }, {}]);
    expect(said).toContain("without limits");
});
