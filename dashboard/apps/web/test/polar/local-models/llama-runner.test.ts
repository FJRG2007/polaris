/**
 * A llama.cpp runner started and stopped through the same deploy ports every
 * container goes through (the host daemon here, mocked): the spec it hands
 * over, what is refused before anything starts, what a stopped container is
 * read as, and the idle time after which it is let go.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposeSpec } from "@polaris/deploy";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";
const APP = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e60";
const TAG = "hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M";
const DRAFT = "hf.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF:Q8_0";
const DIGEST = "a".repeat(64);
const DRAFT_DIGEST = "b".repeat(64);

interface Row {
    id: string;
    engineId: string;
    tag: string;
    draftTag: string | null;
    port: number;
    image: string;
    args: unknown;
    status: string;
    code: string | null;
    onDemand: boolean;
    createdAt: Date;
}

const state = vi.hoisted(() => ({
    runners: [] as Row[],
    ups: [] as ComposeSpec[],
    downs: [] as string[],
    upFails: null as string | null,
    downFails: false,
    show: {} as Record<string, { modelfile: string; model_info: Record<string, unknown>; capabilities?: string[] }>,
    downloadSha: null as string | null,
    health: 200,
    inspect: null as unknown,
    logs: "",
    gpus: null as unknown,
    drm: null as unknown,
    gpuDevices: true,
    taken: new Set<string>()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        installedApp: { findUnique: vi.fn(async () => ({ applicationId: APP, targetId: "target-1" })) },
        deployTarget: {
            findUnique: vi.fn(async () => ({ id: "target-1", kind: "local", hostId: null, runtime: "compose", proxyNetwork: "polaris-proxy" }))
        },
        volume: { findFirst: vi.fn(async () => ({ name: "models", source: "models" })) },
        polarModelDownload: { findUnique: vi.fn(async () => (state.downloadSha ? { sha256: state.downloadSha } : null)) },
        polarLlamaRunner: {
            findMany: vi.fn(async (args?: { where?: { engineId?: string } }) =>
                state.runners.filter((row) => !args?.where?.engineId || row.engineId === args.where.engineId)
            ),
            findUnique: vi.fn(async (args: { where: { engineId_tag: { engineId: string; tag: string } } }) =>
                state.runners.find((row) => row.engineId === args.where.engineId_tag.engineId && row.tag === args.where.engineId_tag.tag) ?? null
            ),
            upsert: vi.fn(async (args: { create: Omit<Row, "id" | "createdAt">; update: Partial<Row>; where: { engineId_tag: { engineId: string; tag: string } } }) => {
                const found = state.runners.find((row) => row.tag === args.where.engineId_tag.tag);
                if (found) Object.assign(found, args.update);
                else state.runners.push({ id: `runner-${state.runners.length + 1}`, createdAt: new Date(), ...args.create } as Row);
                return { id: (found ?? state.runners.at(-1))!.id };
            }),
            updateMany: vi.fn(async (args: { where: { id: string }; data: Partial<Row> }) => {
                for (const row of state.runners) if (row.id === args.where.id) Object.assign(row, args.data);
                return { count: 1 };
            }),
            deleteMany: vi.fn(async (args: { where: { id?: string; engineId?: string } }) => {
                state.runners = state.runners.filter((row) => !(args.where.id ? row.id === args.where.id : row.engineId === args.where.engineId));
                return { count: 1 };
            })
        }
    }
}));

vi.mock("@/lib/polar/server-models/transport", () => ({
    engineEndpoint: vi.fn(async () => ({ kind: "local", host: "172.17.0.1", port: 31_000 })),
    engineFetch: () => async (_input: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        const show = state.show[body.model];
        return show ? Response.json(show) : new Response("not found", { status: 404 });
    },
    endpointFetch: (resolve: () => Promise<{ port: number }>) => async (input: string) => {
        await resolve();
        const path = new URL(input).pathname;
        if (path === "/health") {
            if (state.health === 0) throw new Error("refused");
            return new Response(state.health === 200 ? '{"status":"ok"}' : "{}", { status: state.health });
        }
        return new Response("", { status: 404 });
    }
}));

vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: vi.fn(async () => ({
        composeUp: vi.fn(async (spec: ComposeSpec) => {
            if (state.upFails) throw new Error(state.upFails);
            state.ups.push(spec);
        }),
        composeDown: vi.fn(async (project: string) => {
            if (state.downFails) throw new Error("ssh: connection refused");
            state.downs.push(project);
        }),
        inspect: vi.fn(async () => {
            if (state.inspect === null) throw new Error("No such container");
            return state.inspect;
        }),
        logs: vi.fn(async (_ref: string, onData: (chunk: Buffer) => void) => onData(Buffer.from(state.logs))),
        dispose: vi.fn(async () => undefined)
    }))
}));

vi.mock("@/lib/deploy/host-resources", () => ({ appVolumeName: (id: string, source: string) => `polaris-${id.slice(0, 8)}_${source}` }));
vi.mock("@/lib/apps/port-registry", () => ({ takenHostPorts: vi.fn(async () => state.taken) }));
vi.mock("@/lib/gpu/gpu-live", () => ({ machineGpus: () => state.gpus }));
vi.mock("@/lib/gpu/drm-live", () => ({ machineDrm: () => state.drm }));
vi.mock("@polaris/config", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@polaris/config")>()),
    getCapabilities: () => ({ gpuDevices: state.gpuDevices })
}));
vi.mock("@/lib/deploy/gpu-service", () => ({
    machineSubjectOf: () => "local",
    gpuRefusal: (target: { runtime: string }, hasCards: boolean) => (target.runtime === "swarm" ? "swarm" : hasCards ? null : "noGpu")
}));

import * as llama from "@/lib/polar/local-models/llama";
import { DEFAULT_ENGINE_SETTINGS } from "@/lib/polar/local-models/params";

const GIB = 1024 ** 3;
const engine = { id: ENGINE, ownerId: "admin", serverId: "local" };
const installed = [
    { tag: TAG, sizeBytes: 4.7 * GIB },
    { tag: DRAFT, sizeBytes: 0.6 * GIB }
];
const hardware = { cpu: { model: "", cores: 1 }, ramBytes: 32 * GIB, gpus: [{ vendor: "nvidia" as const, name: "RTX", vramBytes: 12 * GIB, unified: false }] };
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const start = (over: Partial<llama.StartInput> = {}) =>
    llama.startRunner({ actorId: "admin", engine, tag: TAG, load: {}, server: DEFAULT_ENGINE_SETTINGS, hardware, installed, onDemand: false, ...over });

beforeEach(() => {
    llama.resetLlamaState();
    state.runners = [];
    state.ups = [];
    state.downs = [];
    state.upFails = null;
    state.downFails = false;
    state.downloadSha = DIGEST;
    state.health = 200;
    state.inspect = null;
    state.logs = "";
    state.gpus = { gpus: [{}] };
    state.drm = null;
    state.gpuDevices = true;
    state.taken = new Set();
    state.show = {
        [TAG]: {
            modelfile: `FROM /root/.ollama/models/blobs/sha256-${DIGEST}\n`,
            model_info: { "general.architecture": "qwen2", "qwen2.vocab_size": 152_064, "qwen2.context_length": 32_768 }
        },
        [DRAFT]: {
            modelfile: `FROM /root/.ollama/models/blobs/sha256-${DRAFT_DIGEST}\n`,
            model_info: { "general.architecture": "qwen2", "qwen2.vocab_size": 151_936 }
        }
    };
});

describe("starting a runner", () => {
    it("hands the host daemon one container on the CUDA build, its flags as the command, the models volume mounted by name", async () => {
        expect(await start({ load: { contextLength: 16_384, useMlock: true } })).toBeNull();
        await settle();
        expect(state.ups).toHaveLength(1);
        const spec = state.ups[0]!;
        const service = spec.services[0]!;
        expect(service.image).toMatch(/^ghcr\.io\/ggml-org\/llama\.cpp:server-cuda-b\d+@sha256:[a-f0-9]{64}$/);
        expect(service.gpus).toBe("all");
        expect(spec.externalVolumes).toEqual([`polaris-${APP.slice(0, 8)}_models`]);
        expect(service.ports[0]).toMatchObject({ host: 41_000, container: 8080, hostIp: "172.17.0.1" });
        expect(service.command).toEqual(expect.arrayContaining(["--model", `/ollama/models/blobs/sha256-${DIGEST}`, "--ctx-size", "16384", "--load-mode", "mmap+mlock"]));
        expect(state.runners[0]).toMatchObject({ engineId: ENGINE, tag: TAG, port: 41_000, status: "starting", onDemand: false, startedById: "admin" });
    });

    it("runs the CPU build where the machine's cards cannot be handed over", async () => {
        state.gpus = null;
        await start();
        await settle();
        expect(state.ups[0]!.services[0]!.image).toMatch(/:server-b\d+@sha256:[a-f0-9]{64}$/);
        expect(state.ups[0]!.services[0]!.gpus).toBeUndefined();
        expect(state.ups[0]!.services[0]!.command).toEqual(expect.arrayContaining(["--n-gpu-layers", "0"]));
    });

    it("takes a port nobody else holds", async () => {
        state.taken = new Set(["tcp:41000", "udp:41001"]);
        state.runners.push({ id: "other", engineId: "x", tag: "t", draftTag: null, port: 41_001, image: "", args: [], status: "ready", code: null, onDemand: false, createdAt: new Date() });
        await start();
        expect(state.runners.find((row) => row.tag === TAG)!.port).toBe(41_002);
    });

    it("pairs the draft model the rule allows, by its own file", async () => {
        expect(await start({ load: { draftModel: DRAFT, draftMax: 8 } })).toBeNull();
        await settle();
        const command = state.ups[0]!.services[0]!.command!;
        expect(command).toEqual(expect.arrayContaining(["--spec-draft-model", `/ollama/models/blobs/sha256-${DRAFT_DIGEST}`, "--spec-draft-n-max", "8"]));
        expect(state.runners[0]!.draftTag).toBe(DRAFT);
    });

    it("refuses a draft of another vocabulary, a model from Ollama's own library and a file the Hub did not publish", async () => {
        state.show[DRAFT]!.model_info = { "general.architecture": "qwen2", "qwen2.vocab_size": 32_000 };
        expect(await start({ load: { draftModel: DRAFT } })).toBe("draft");
        expect(await start({ tag: "qwen3:8b" })).toBe("not-gguf");
        state.downloadSha = "f".repeat(64);
        expect(await start()).toBe("unverified");
        expect(state.ups).toEqual([]);
        expect(state.runners).toEqual([]);
    });

    it("refuses a modelfile that points outside the models volume", async () => {
        state.show[TAG]!.modelfile = "FROM /etc/shadow\n";
        expect(await start()).toBe("not-gguf");
        expect(state.ups).toEqual([]);
    });

    it("records a start the daemon refused in a word", async () => {
        state.upFails = 'could not select device driver "nvidia" with capabilities: [[gpu]]';
        await start();
        await settle();
        expect(state.runners[0]).toMatchObject({ status: "failed", code: "gpu" });
    });
});

describe("an AMD or Intel card", () => {
    const amdCard = {
        vendor: "amd",
        vendorId: "1002",
        deviceId: "744c",
        name: "AMD Radeon RX 7900 XTX",
        vramBytes: 24 * GIB,
        integrated: false,
        driver: "amdgpu",
        renderNode: "renderD128",
        renderGid: 992,
        slot: "0000:03:00.0"
    };
    const amd = { cpu: { model: "", cores: 1 }, ramBytes: 64 * GIB, gpus: [{ vendor: "amd" as const, name: "AMD Radeon RX 7900 XTX", vramBytes: 24 * GIB, unified: false }] };

    beforeEach(() => {
        state.gpus = null;
        state.drm = { cards: [amdCard], kfd: true, gfxTargets: ["gfx1100"], arch: "x86_64" };
    });

    it("runs a card ROCm was built for on ROCm, handed /dev/kfd and /dev/dri with the render group", async () => {
        expect(await start({ hardware: amd })).toBeNull();
        await settle();
        const service = state.ups[0]!.services[0]!;
        expect(service.image).toMatch(/:server-rocm-b\d+@sha256:[a-f0-9]{64}$/);
        expect(service.devices).toEqual(["/dev/kfd", "/dev/dri"]);
        expect(service.groupAdd).toEqual([992]);
        expect(service.gpus).toBeUndefined();
        expect(service.command).not.toEqual(expect.arrayContaining(["--n-gpu-layers", "0"]));
    });

    it("runs any other AMD card, and Intel's, on Vulkan through /dev/dri", async () => {
        state.drm = { cards: [{ ...amdCard, renderGid: null }], kfd: true, gfxTargets: ["gfx1010"], arch: "x86_64" };
        await start({ hardware: amd });
        await settle();
        expect(state.ups[0]!.services[0]!.image).toMatch(/:server-vulkan-b\d+@sha256:[a-f0-9]{64}$/);
        expect(state.ups[0]!.services[0]!.devices).toEqual(["/dev/dri"]);
        expect(state.ups[0]!.services[0]!.groupAdd).toBeUndefined();

        state.ups = [];
        state.runners = [];
        llama.resetLlamaState();
        state.drm = { cards: [{ ...amdCard, vendor: "intel", vendorId: "8086", deviceId: "56a0", driver: "i915" }], kfd: false, gfxTargets: [], arch: "x86_64" };
        await start({ hardware: { ...amd, gpus: [{ vendor: "intel", name: "Intel Arc A770", vramBytes: 0, unified: false }] } });
        await settle();
        expect(state.ups[0]!.services[0]!.image).toMatch(/:server-vulkan-b\d+@sha256:[a-f0-9]{64}$/);
    });

    it("moves to Vulkan after ROCm failed, and stays there", async () => {
        await start({ hardware: amd });
        await settle();
        expect(state.ups[0]!.services[0]!.image).toMatch(/:server-rocm-/);
        state.runners[0]!.status = "failed";
        state.runners[0]!.code = "gpu";
        await start({ hardware: amd });
        await settle();
        expect(state.ups[1]!.services[0]!.image).toMatch(/:server-vulkan-/);
        state.runners[0]!.status = "ready";
        await start({ hardware: amd });
        await settle();
        expect(state.ups[2]!.services[0]!.image).toMatch(/:server-vulkan-/);
        // Out of memory is the model's size, not ROCm: tried on ROCm again.
        expect(llama.stayOffRocm({ image: "ghcr.io/ggml-org/llama.cpp:server-rocm-b12352", status: "failed", code: "memory" })).toBe(false);
        expect(llama.stayOffRocm(null)).toBe(false);
    });

    it("runs on the processor where this machine's daemon predates devices, and says the update brings it", async () => {
        state.gpuDevices = false;
        await start({ hardware: amd });
        await settle();
        expect(state.ups[0]!.services[0]!.image).toMatch(/:server-b\d+@sha256:[a-f0-9]{64}$/);
        expect(state.ups[0]!.services[0]!.devices).toBeUndefined();
        expect(await llama.llamaPlacement({ kind: "local", hostId: null, runtime: "compose" }, amd)).toMatchObject({ variant: "cpu", note: "card-unused", reason: "update" });
    });

    it("hands nothing to a swarm stack, nor a card without a driver, and says which", async () => {
        expect(await llama.llamaPlacement({ kind: "local", hostId: null, runtime: "swarm" }, amd)).toMatchObject({ variant: "cpu", reason: "swarm" });
        state.drm = { cards: [{ ...amdCard, driver: null, renderNode: null }], kfd: false, gfxTargets: [], arch: "x86_64" };
        expect(await llama.llamaPlacement({ kind: "host", hostId: "h1", runtime: "compose" }, amd)).toMatchObject({ variant: "cpu", reason: "driver" });
        // A server reached over SSH needs no daemon of this machine's.
        state.gpuDevices = false;
        state.drm = { cards: [amdCard], kfd: false, gfxTargets: [], arch: "x86_64" };
        expect(await llama.llamaPlacement({ kind: "host", hostId: "h1", runtime: "compose" }, amd)).toMatchObject({ variant: "vulkan", note: null, reason: null });
    });

    it("leaves a machine with no card on the processor and says nothing", async () => {
        state.drm = null;
        expect(await llama.llamaPlacement({ kind: "local", hostId: null, runtime: "compose" }, { ...amd, gpus: [] })).toMatchObject({ variant: "cpu", note: null, reason: null });
    });
});

describe("stopping a runner", () => {
    it("takes its project down through the ports and forgets it", async () => {
        await start();
        await settle();
        expect(await llama.stopRunner(engine, TAG)).toBeNull();
        expect(state.downs).toEqual([state.ups[0]!.project]);
        expect(state.runners).toEqual([]);
    });

    it("keeps the row when the server does not answer, so it can be taken down later", async () => {
        await start();
        await settle();
        state.downFails = true;
        expect(await llama.stopRunner(engine, TAG)).toBe("unreachable");
        expect(state.runners).toHaveLength(1);
    });

    it("takes down every runner reading a file before it is removed, as model or as draft", async () => {
        await start({ load: { draftModel: DRAFT } });
        await settle();
        await llama.stopRunnersReading(engine, DRAFT);
        expect(state.downs).toHaveLength(1);
        expect(state.runners).toEqual([]);
    });
});

describe("what a runner is doing", () => {
    const row = (over: Partial<Row> = {}): llama.RunnerRow => ({
        id: "r1",
        engineId: ENGINE,
        tag: TAG,
        draftTag: null,
        port: 41_000,
        image: "img",
        args: [],
        status: "starting",
        code: null,
        onDemand: false,
        createdAt: new Date(),
        ...over
    });

    it("is ready when /health answers, loading while it answers 503", async () => {
        state.runners = [row() as unknown as Row];
        expect(await llama.runnerStatus(engine, row())).toEqual({ state: "ready" });
        expect(state.runners[0]!.status).toBe("ready");
        llama.resetLlamaState();
        state.health = 503;
        expect(await llama.runnerStatus(engine, row())).toEqual({ state: "loading" });
    });

    it("says why a stopped container stopped, from its last lines, never the lines", async () => {
        state.runners = [row() as unknown as Row];
        state.health = 0;
        state.inspect = [{ State: { Status: "exited", Running: false } }];
        state.logs = "llama_model_load: error loading model: unknown model architecture: 'qwen9'\n";
        expect(await llama.runnerStatus(engine, row())).toEqual({ state: "failed", code: "architecture" });
        expect(state.runners[0]).toMatchObject({ status: "failed", code: "architecture" });
    });

    it("reads a container killed for memory as memory", async () => {
        state.health = 0;
        state.inspect = { State: { Status: "exited", OOMKilled: true } };
        expect(await llama.runnerStatus(engine, row())).toEqual({ state: "failed", code: "memory" });
    });

    it("waits for a container that is not there yet, then gives up on it", async () => {
        state.health = 0;
        expect(await llama.runnerStatus(engine, row())).toEqual({ state: "starting" });
        llama.resetLlamaState();
        expect(await llama.runnerStatus(engine, row({ createdAt: new Date(Date.now() - 10 * 60_000) }))).toEqual({ state: "failed", code: "exited" });
    });
});

describe("the idle time", () => {
    const at = new Date(1_000_000);
    it("lets go after the model's own idle time, or the server's for one started by an answer", () => {
        expect(llama.idleExpired({ onDemand: false, createdAt: at }, { idleMinutes: 5 }, 1_000_000, 5, 1_000_000 + 6 * 60_000)).toBe(true);
        expect(llama.idleExpired({ onDemand: false, createdAt: at }, { idleMinutes: 5 }, 1_000_000 + 2 * 60_000, 5, 1_000_000 + 6 * 60_000)).toBe(false);
        expect(llama.idleExpired({ onDemand: false, createdAt: at }, { idleMinutes: 0 }, undefined, 5, 1e12)).toBe(false);
        expect(llama.idleExpired({ onDemand: true, createdAt: at }, { idleMinutes: 0 }, undefined, 5, 1_000_000 + 6 * 60_000)).toBe(true);
    });
});
