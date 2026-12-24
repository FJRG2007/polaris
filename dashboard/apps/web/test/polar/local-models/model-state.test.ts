import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: { agentRunner: db } }));

import * as catalogue from "@/lib/polar/local-models/catalogue";

const RUNNER = "0193f6a4-7b2c-7d3e-8f4a-5b6c7d8e9f01";
const NOW = Date.parse("2026-11-29T12:00:00Z");
const ONLINE = { relayNode: "node-a", lastSeenAt: new Date(NOW - 5_000) };
const OFFLINE = { relayNode: "node-a", lastSeenAt: new Date(NOW - 60 * 60_000) };

function served(...servers: unknown[]) {
    return { features: ["local-models"], localModels: servers };
}

const OLLAMA = { server: "ollama", host: "loopback", models: [{ id: "llama3.2:3b" }] };
const REF = { runnerId: RUNNER, server: "ollama" as const, host: "loopback", model: "llama3.2:3b" };

beforeEach(() => {
    db.findMany.mockReset();
    db.findFirst.mockReset();
});

describe("servedBy", () => {
    it("keeps every valid server when a newer runner announces one this build does not know", () => {
        const kept = catalogue.servedBy(served({ server: "llamafile", host: "loopback", models: [{ id: "x" }] }, OLLAMA));
        expect(kept.map((one) => one.server)).toEqual(["ollama"]);
    });

    it("keeps the valid models of a server when one model is malformed", () => {
        const kept = catalogue.servedBy(served({ ...OLLAMA, models: [{ id: "a".repeat(500) }, { id: "qwen3:8b" }] }));
        expect(kept[0]?.models.map((one) => one.id)).toEqual(["qwen3:8b"]);
    });

    it("is empty without the feature or with no list", () => {
        expect(catalogue.servedBy({ localModels: [OLLAMA] })).toEqual([]);
        expect(catalogue.servedBy({ features: ["local-models"] })).toEqual([]);
        expect(catalogue.servedBy(null)).toEqual([]);
        expect(catalogue.servedBy(served("not an object"))).toEqual([]);
    });
});

describe("localModelState", () => {
    it("is ready while the computer is online and still lists the model", async () => {
        db.findFirst.mockResolvedValue({ ...ONLINE, capabilities: served(OLLAMA) });
        expect(await catalogue.localModelState("user-1", REF, NOW)).toBe("ready");
        expect(db.findFirst.mock.calls[0]![0].where).toMatchObject({ id: RUNNER, userId: "user-1" });
    });

    it("says offline, unreachable or model-missing for a stale pick", async () => {
        db.findFirst.mockResolvedValueOnce(null);
        expect(await catalogue.localModelState("user-1", REF, NOW)).toBe("offline");
        db.findFirst.mockResolvedValueOnce({ ...OFFLINE, capabilities: served(OLLAMA) });
        expect(await catalogue.localModelState("user-1", REF, NOW)).toBe("offline");
        db.findFirst.mockResolvedValueOnce({ ...ONLINE, capabilities: served({ ...OLLAMA, server: "lmstudio" }) });
        expect(await catalogue.localModelState("user-1", REF, NOW)).toBe("unreachable");
        db.findFirst.mockResolvedValueOnce({ ...ONLINE, capabilities: served({ ...OLLAMA, models: [{ id: "qwen3:8b" }] }) });
        expect(await catalogue.localModelState("user-1", REF, NOW)).toBe("model-missing");
    });
});

describe("localModelRunners", () => {
    it("keeps only the person's online computers that serve a model", async () => {
        db.findMany.mockResolvedValue([
            { id: "a", name: "Desk", ...ONLINE, capabilities: served(OLLAMA) },
            { id: "b", name: "Laptop", ...OFFLINE, capabilities: served(OLLAMA) },
            { id: "c", name: "Server", ...ONLINE, capabilities: served() }
        ]);
        const rows = await catalogue.localModelRunners("user-1", NOW);
        expect(rows.map((row) => row.id)).toEqual(["a"]);
        expect(db.findMany.mock.calls[0]![0].where).toMatchObject({ userId: "user-1" });
    });

    it("offers the model under its computer and reads its own id back", async () => {
        db.findMany.mockResolvedValue([{ id: RUNNER, name: "Desk", ...ONLINE, capabilities: served(OLLAMA) }]);
        const provider = catalogue.localModelsProvider(await catalogue.localModelRunners("user-1", NOW), "Your computers");
        const model = provider!.models[0]!;
        expect(model.name).toBe("llama3.2:3b - Desk");
        expect(catalogue.readLocalModelId(model.model)).toEqual(REF);
    });
});

describe("localModelFacts", () => {
    const HARDWARE = { cpu: { model: "CPU", cores: 8 }, ramBytes: 32 * 1024 ** 3, gpus: [{ vendor: "nvidia", name: "GPU", vramBytes: 12 * 1024 ** 3, unified: false }] };

    it("reads the computer's hardware and the model's size from the same row", async () => {
        db.findFirst.mockResolvedValue({ ...ONLINE, capabilities: { ...served({ ...OLLAMA, models: [{ id: "llama3.2:3b", size: 2_000_000_000 }] }), hardware: HARDWARE } });
        expect(await catalogue.localModelFacts("user-1", REF, NOW)).toEqual({ state: "ready", hardware: HARDWARE, sizeBytes: 2_000_000_000 });
        expect(db.findFirst).toHaveBeenCalledTimes(1);
    });

    it("leaves both unknown for an older runner that reports neither, or hardware that does not read", async () => {
        db.findFirst.mockResolvedValueOnce({ ...ONLINE, capabilities: served(OLLAMA) });
        expect(await catalogue.localModelFacts("user-1", REF, NOW)).toEqual({ state: "ready", hardware: null, sizeBytes: null });
        db.findFirst.mockResolvedValueOnce({ ...ONLINE, capabilities: { ...served(OLLAMA), hardware: { ramBytes: "lots" } } });
        expect((await catalogue.localModelFacts("user-1", REF, NOW)).hardware).toBeNull();
    });
});
