/**
 * Hub downloads onto a model server: the size and hash come from the Hub as
 * the server reads it, never from the request; a server's free disk must hold
 * the download and those under way; a pull streams into a row so a restart
 * shows it paused; pause keeps what arrived and resume continues; cancel drops
 * it; and what arrived with the wrong hash is deleted from the server.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";
const SHA = "e".repeat(64);
const SIZE = 4_000_000;
const REF = "hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M";

const state = vi.hoisted(() => ({
    rows: new Map<string, Record<string, unknown>>(),
    calls: [] as { path: string; body: unknown }[],
    pullLines: [] as string[],
    hold: null as null | (() => void),
    freeDisk: 100 * 1024 ** 3 as number | undefined,
    engine: { id: "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f", ownerId: "admin", status: "running", serverId: "local", serverName: "Box" } as Record<string, unknown> | null
}));

vi.mock("@polaris/db", () => {
    const key = (where: { engineId_ref?: { engineId: string; ref: string }; id?: string }) =>
        where.engineId_ref ? `${where.engineId_ref.engineId}|${where.engineId_ref.ref}` : [...state.rows.entries()].find(([, row]) => row.id === where.id)?.[0];
    return {
        prisma: {
            polarModelDownload: {
                upsert: vi.fn(async (args: { where: { engineId_ref: { engineId: string; ref: string } }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
                    const k = key(args.where)!;
                    const existing = state.rows.get(k);
                    const row = existing ? { ...existing, ...args.update } : { id: `row-${state.rows.size + 1}`, phase: "queued", receivedBytes: 0n, code: null, updatedAt: new Date(), ...args.create };
                    state.rows.set(k, row);
                    return { id: row.id };
                }),
                update: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
                    const k = key(args.where);
                    if (k) state.rows.set(k, { ...state.rows.get(k)!, ...args.data });
                    return {};
                }),
                findUnique: vi.fn(async (args: { where: { engineId_ref: { engineId: string; ref: string } } }) => state.rows.get(key(args.where)!) ?? null),
                findMany: vi.fn(async (args: { where: { engineId: string }; take: number }) => {
                    expect(args.take).toBeLessThanOrEqual(50);
                    return [...state.rows.values()].filter((row) => row.engineId === args.where.engineId);
                }),
                deleteMany: vi.fn(async (args: { where: { id?: string; engineId?: string; ref?: string } }) => {
                    for (const [k, row] of state.rows) {
                        if ((args.where.id && row.id === args.where.id) || (args.where.ref && row.ref === args.where.ref) || (!args.where.id && !args.where.ref && row.engineId === args.where.engineId)) state.rows.delete(k);
                    }
                    return { count: 1 };
                })
            }
        }
    };
});

vi.mock("@/lib/polar/server-models/transport", () => ({
    engineFetch: () => async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        state.calls.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
        if (path !== "/api/pull") return new Response("{}");
        const encoder = new TextEncoder();
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
                for (const line of state.pullLines) controller.enqueue(encoder.encode(`${line}\n`));
                if (state.hold) {
                    await new Promise<void>((resolve) => {
                        state.hold = resolve;
                        signal?.addEventListener("abort", () => {
                            controller.error(new Error("aborted"));
                            resolve();
                        });
                    });
                    return;
                }
                controller.close();
            }
        });
        return new Response(stream);
    }
}));

vi.mock("@/lib/polar/server-models/service", () => ({
    engineOn: vi.fn(async () => state.engine),
    listEngines: vi.fn(async () => []),
    serverHardwareOf: vi.fn(async () => ({ cpu: { model: "", cores: 1 }, ramBytes: 64 * 1024 ** 3, gpus: [], ...(state.freeDisk === undefined ? {} : { freeDiskBytes: state.freeDisk }) }))
}));

vi.mock("@/lib/polar/local-models/hf-service", () => ({
    hfRepo: vi.fn(async (_user: string, id: unknown) =>
        id === "bartowski/Qwen3-8B-GGUF"
            ? {
                  id,
                  format: "gguf",
                  gated: false,
                  paramsB: 8,
                  architecture: "qwen3",
                  contextLength: 40960,
                  uses: [],
                  license: null,
                  projector: null,
                  totalBytes: SIZE,
                  quants: [
                      { quant: "Q4_K_M", bits: 4.6, files: [{ path: "Qwen3-8B-Q4_K_M.gguf", sizeBytes: SIZE, sha256: SHA }], sizeBytes: SIZE, sharded: false, blocked: null },
                      { quant: "Q8_0", bits: 8.5, files: [{ path: "a-00001-of-00002.gguf", sizeBytes: 1, sha256: null }], sizeBytes: 2, sharded: true, blocked: "sharded" }
                  ]
              }
            : "not-found"
    )
}));

import * as downloads from "@/lib/polar/local-models/downloads";

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const line = (value: unknown) => JSON.stringify(value);

beforeEach(async () => {
    await downloads.forgetDownloads(ENGINE);
    state.rows.clear();
    state.calls = [];
    state.pullLines = [];
    state.hold = null;
    state.freeDisk = 100 * 1024 ** 3;
    state.engine = { id: ENGINE, ownerId: "admin", status: "running", serverId: "local", serverName: "Box" };
});

describe("starting a download", () => {
    it("pulls the Hub's reference and checks what arrived against the Hub's hash", async () => {
        state.pullLines = [line({ status: "pulling manifest" }), line({ digest: `sha256:${SHA}`, total: SIZE, completed: SIZE }), line({ status: "verifying sha256 digest" }), line({ status: "success" })];
        expect(await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q4_K_M")).toBeNull();
        await settle();
        expect(state.calls[0]).toEqual({ path: "/api/pull", body: { model: REF, stream: true } });
        const [view] = await downloads.downloadsOn(ENGINE);
        expect(view).toMatchObject({ ref: REF, phase: "done", receivedBytes: SIZE, sizeBytes: SIZE, checked: true });
        expect(state.rows.get(`${ENGINE}|${REF}`)).toMatchObject({ sha256: SHA, sizeBytes: BigInt(SIZE), startedById: "admin" });
    });

    it("deletes from the server what arrived with another hash", async () => {
        state.pullLines = [line({ digest: `sha256:${"f".repeat(64)}`, total: SIZE, completed: SIZE }), line({ status: "success" })];
        await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q4_K_M");
        await settle();
        const [view] = await downloads.downloadsOn(ENGINE);
        expect(view).toMatchObject({ phase: "failed", code: "checksum" });
        expect(state.calls.some((call) => call.path === "/api/delete" && (call.body as { model: string }).model === REF)).toBe(true);
    });

    it("refuses what the Hub does not have, a quantization it cannot pull, and a server without a model server", async () => {
        expect(await downloads.startDownload("admin", "local", "nobody/nothing", "Q4_K_M")).toBe("not-found");
        expect(await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q2_K")).toBe("not-found");
        expect(await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q8_0")).toBe("blocked");
        state.engine = null;
        expect(await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q4_K_M")).toBe("absent");
        expect(state.calls).toEqual([]);
    });

    it("refuses a download the server's free disk cannot hold", async () => {
        state.freeDisk = SIZE;
        expect(await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q4_K_M")).toBe("disk");
        expect(state.calls).toEqual([]);
    });
});

describe("pause, resume, cancel", () => {
    it("pauses keeping the row, resumes by pulling again, cancels by dropping it", async () => {
        state.pullLines = [line({ digest: `sha256:${SHA}`, total: SIZE, completed: SIZE / 2 })];
        state.hold = () => undefined;
        await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q4_K_M");
        await settle();
        expect((await downloads.downloadsOn(ENGINE))[0]).toMatchObject({ phase: "downloading", receivedBytes: SIZE / 2 });
        expect(await downloads.controlDownload("local", REF, "pause")).toBeNull();
        await settle();
        expect((await downloads.downloadsOn(ENGINE))[0]).toMatchObject({ phase: "paused", receivedBytes: SIZE / 2 });
        expect(state.rows.get(`${ENGINE}|${REF}`)!.phase).toBe("paused");
        state.hold = null;
        state.pullLines = [line({ digest: `sha256:${SHA}`, total: SIZE, completed: SIZE }), line({ status: "success" })];
        expect(await downloads.controlDownload("local", REF, "resume")).toBeNull();
        await settle();
        expect(state.calls.filter((call) => call.path === "/api/pull")).toHaveLength(2);
        expect((await downloads.downloadsOn(ENGINE))[0]!.phase).toBe("done");
        expect(await downloads.clearDownload("local", REF)).toBeNull();
        expect(await downloads.downloadsOn(ENGINE)).toEqual([]);
    });

    it("cancels a running download and forgets it", async () => {
        state.pullLines = [line({ digest: `sha256:${SHA}`, total: SIZE, completed: 10 })];
        state.hold = () => undefined;
        await downloads.startDownload("admin", "local", "bartowski/Qwen3-8B-GGUF", "Q4_K_M");
        await settle();
        expect(await downloads.controlDownload("local", REF, "cancel")).toBeNull();
        await settle();
        expect(await downloads.downloadsOn(ENGINE)).toEqual([]);
    });

    it("shows a row a restart left mid-download as paused, and resumes it from the row", async () => {
        state.rows.set(`${ENGINE}|${REF}`, { id: "old", engineId: ENGINE, ref: REF, repo: "bartowski/Qwen3-8B-GGUF", quant: "Q4_K_M", sizeBytes: BigInt(SIZE), sha256: SHA, phase: "downloading", receivedBytes: 100n, code: null });
        expect((await downloads.downloadsOn(ENGINE))[0]).toMatchObject({ phase: "paused", receivedBytes: 100 });
        state.pullLines = [line({ digest: `sha256:${SHA}`, total: SIZE, completed: SIZE }), line({ status: "success" })];
        expect(await downloads.controlDownload("local", REF, "resume")).toBeNull();
        await settle();
        expect((await downloads.downloadsOn(ENGINE))[0]!.phase).toBe("done");
    });

    it("refuses a reference that is not a Hub model's, and one it does not hold", async () => {
        expect(await downloads.controlDownload("local", "qwen3:8b", "pause")).toBe("not-found");
        expect(await downloads.controlDownload("local", "hf.co/../x:Q4", "cancel")).toBe("not-found");
        expect(await downloads.controlDownload("local", REF, "pause")).toBe("not-found");
    });
});
