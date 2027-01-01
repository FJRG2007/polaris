/**
 * Filling a new service's volumes from the container it is made from: the old
 * side is only ever read, the new volumes are the ones its deploy will mount, and
 * the copying container goes away however it ends.
 */

import type { ComposeSpec } from "@polaris/deploy";
import { beforeEach, describe, expect, it, vi } from "vitest";

const app = {
    id: "00000000-0000-4000-8000-0000000000aa",
    slug: "web",
    environment: { project: { slug: "shop" } },
    volumes: [
        { name: "web-media", source: "web-media", mountPath: "/media" },
        { name: "web-data", source: "web-data", mountPath: "/data" }
    ],
    target: { id: "t", kind: "local", hostId: null, runtime: "compose", proxyNetwork: "" }
};
vi.mock("@polaris/db", () => ({ prisma: { application: { findFirst: async () => app } } }));
vi.mock("@/lib/apps/install-duplicate", () => ({
    copyFits: (need: number, free: number) => need <= free
}));
const calls: string[][] = [];
let copyCode = 0;
let archive = new Uint8Array(2048);
const up = vi.fn(async (_spec: ComposeSpec) => undefined);
const down = vi.fn(async (_project: string) => undefined);
const written: number[] = [];
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async () => ({
        composeUp: up,
        composeDown: down,
        runIn: async (container: string, argv: string[]) => {
            calls.push([container, ...argv]);
            if (argv[0] === "df") return { code: 0, output: "Filesystem\n/dev/x 9 9 1000000 1% /" };
            return { code: argv[0] === "sh" ? copyCode : 0, output: "" };
        },
        readCommand: async (container: string, argv: string[]) => {
            calls.push([container, ...argv]);
            return new Blob([archive]).stream();
        },
        writeFile: async (_container: string, _path: string, body: AsyncIterable<Buffer>, size: number) => {
            for await (const _chunk of body);
            written.push(size);
        },
        dispose: async () => undefined
    })
}));

const { bringFiles } = await import("@/lib/deploy/platform-import/held-files");
const held = { container: "shop-web-1", volumes: { "/media": "shop_media", "/data": null } };

beforeEach(() => {
    calls.length = 0;
    written.length = 0;
    copyCode = 0;
    archive = new Uint8Array(2048);
    vi.clearAllMocks();
});

describe("bringing a container's files", () => {
    it("mounts the engine's volume beside its copy, and reads a folder through the container", async () => {
        await bringFiles(app.id, "owner", held);
        const spec = up.mock.calls[0]?.[0] as ComposeSpec;
        expect(spec.volumes).toEqual(["web-media", "web-data"]);
        expect(spec.externalVolumes).toEqual(["shop_media"]);
        expect(spec.services[0]?.volumes.map((volume) => [volume.source, volume.target])).toEqual([
            ["web-media", "/polaris-to/0"],
            ["shop_media", "/polaris-from/0"],
            ["web-data", "/polaris-to/1"]
        ]);
        expect(calls.filter(([container]) => container === "shop-web-1")).toEqual([
            ["shop-web-1", "tar", "-cf", "-", "-C", "/data", "."]
        ]);
        expect(written).toEqual([2048]);
        expect(down).toHaveBeenCalledWith(spec.project);
    });

    it("says there is no room, and still takes its container away", async () => {
        copyCode = 3;
        await expect(bringFiles(app.id, "owner", held)).rejects.toThrow("not enough room");
        expect(down).toHaveBeenCalledTimes(1);
    });

    it("does not take silence for an empty folder", async () => {
        archive = new Uint8Array(0);
        await expect(bringFiles(app.id, "owner", held)).rejects.toThrow("could not be read");
        expect(written).toEqual([]);
    });

    it("starts nothing when there is nothing to bring", async () => {
        await bringFiles(app.id, "owner", { container: "x", volumes: {} });
        expect(up).not.toHaveBeenCalled();
    });
});
