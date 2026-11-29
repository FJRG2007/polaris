import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/ssh", () => ({ forwardOut: vi.fn() }));
vi.mock("@/lib/connection-pool", () => ({ borrowSsh: vi.fn() }));
vi.mock("@/lib/deploy/dial", () => ({ localDialHost: vi.fn() }));
vi.mock("@/lib/host-service", () => ({ getHostConnectionUnscoped: vi.fn() }));

import { bindRefusal } from "@/lib/polar/server-models/transport";
import * as rows from "@/lib/polar/server-models/rows";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";

describe("server model ids", () => {
    it("round-trips an engine and a tag", () => {
        const id = rows.serverModelId({ engineId: ENGINE, tag: "qwen3:8b" });
        expect(rows.readServerModelId(id)).toEqual({ engineId: ENGINE, tag: "qwen3:8b" });
    });

    it("refuses what is not one", () => {
        expect(rows.readServerModelId("qwen3:8b")).toBeNull();
        expect(rows.readServerModelId(`${ENGINE}:`)).toBeNull();
        expect(rows.readServerModelId(`${ENGINE}:Not A Tag`)).toBeNull();
    });
});

describe("serverHardware", () => {
    it("is null before memory is measured", () => {
        expect(rows.serverHardware(null, [])).toBeNull();
        expect(rows.serverHardware({ memTotalBytes: null, diskTotalBytes: null, diskUsedBytes: null }, [])).toBeNull();
    });

    it("maps a sample and NVIDIA cards", () => {
        const hardware = rows.serverHardware(
            { memTotalBytes: 64n * 2n ** 30n, diskTotalBytes: 1000n, diskUsedBytes: 400n },
            [{ index: 0, uuid: "GPU-1", name: "RTX 4090", utilizationPercent: null, memoryUsedBytes: null, memoryTotalBytes: 24 * 2 ** 30, temperatureC: null, powerWatts: null }]
        );
        expect(hardware).toEqual({
            cpu: { model: "", cores: 1 },
            ramBytes: 64 * 2 ** 30,
            gpus: [{ vendor: "nvidia", name: "RTX 4090", vramBytes: 24 * 2 ** 30, unified: false }],
            freeDiskBytes: 600
        });
    });
});

describe("pull progress", () => {
    const fold = (lines: string[]) => lines.reduce(rows.readPullLine, rows.PULL_START);

    it("sums every layer", () => {
        const state = fold([
            '{"status":"pulling manifest"}',
            '{"status":"pulling a","digest":"sha256:a","total":100,"completed":50}',
            '{"status":"pulling b","digest":"sha256:b","total":300,"completed":100}',
            "not json"
        ]);
        expect(rows.pullJob("qwen3:8b", state)).toEqual({ kind: "pull", tag: "qwen3:8b", step: "pull", received: 150, total: 400 });
        expect(rows.pullJob("qwen3:8b", state, true).step).toBe("paused");
    });

    it("ends on success and fails on an error", () => {
        expect(rows.pullJob("a:b", fold(['{"status":"success"}'])).step).toBe("done");
        expect(rows.pullJob("a:b", fold(['{"error":"pull model manifest: file does not exist"}']))).toEqual({
            kind: "pull",
            tag: "a:b",
            step: "failed",
            code: "not-found"
        });
        expect(rows.pullFailure("no space left on device")).toBe("disk");
    });
});

describe("readTags and the picker provider", () => {
    it("keeps only valid tags", () => {
        expect(rows.readTags({ models: [{ name: "qwen3:8b" }, { name: "Bad Tag" }, {}] })).toEqual(["qwen3:8b"]);
        expect(rows.readTags(null)).toEqual([]);
    });

    it("offers each tag under its server, and nothing when none lists one", () => {
        const provider = rows.serverModelsProvider([{ engine: { id: ENGINE, serverName: "box" }, tags: ["qwen3:8b"] }], "Your servers");
        expect(provider?.provider).toBe(rows.SERVER_MODELS_PROVIDER);
        expect(provider?.models[0]?.model).toBe(`${ENGINE}:qwen3:8b`);
        expect(rows.serverModelsProvider([{ engine: { id: ENGINE, serverName: "box" }, tags: [] }], "x")).toBeNull();
    });
});

describe("bindRefusal", () => {
    it("allows private addresses only", () => {
        expect(bindRefusal("172.17.0.1")).toBeNull();
        expect(bindRefusal("127.0.0.1")).toBeNull();
        expect(bindRefusal("192.168.1.10")).toBeNull();
        expect(bindRefusal("8.8.8.8")).toBe("public");
        expect(bindRefusal("0.0.0.0")).toBe("public");
        expect(bindRefusal("host.docker.internal")).toBe("public");
    });
});
