import { Readable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";

const daemon = vi.hoisted(() => ({ buildNoCache: true, asked: [] as unknown[] }));

vi.mock("@polaris/config", async (real) => ({
    ...(await real<object>()),
    getCapabilities: () => ({ buildOptions: true, buildNoCache: daemon.buildNoCache })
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
