/**
 * The pure half of vLLM and SGLang on a model server: the pinned images,
 * which machines can run them, how many cards a model is split across, the
 * flags each is started with, the container it runs in, and what its output
 * says went wrong, read into words.
 */

import { describe, expect, it } from "vitest";
import * as sa from "@/lib/polar/local-models/serving-args";
import { snapshotRef } from "@/lib/polar/local-models/snapshot-ref";
import { DEFAULT_ENGINE_SETTINGS } from "@/lib/polar/local-models/params";

const REF = snapshotRef("Qwen/Qwen3-8B", "0123456789abcdef0123456789abcdef01234567");
const PATH = "/models/polaris-snapshots/Qwen/Qwen3-8B/0123456789abcdef0123456789abcdef01234567";

const launch = (over: Partial<sa.ServingLaunch> = {}): sa.ServingLaunch => ({
    engine: "vllm",
    ref: REF,
    load: {},
    server: { kvCacheType: "f16", parallel: 1 },
    context: 8192,
    tensorParallel: 1,
    ...over
});

describe("the images", () => {
    it("are each project's own, pinned by tag and digest", () => {
        for (const engine of sa.SERVING_ENGINES) {
            expect(sa.servingImage(engine)).toMatch(/^[a-z0-9]+\/[a-z0-9-]+:v[\d.]+@sha256:[0-9a-f]{64}$/);
        }
        expect(sa.servingImage("vllm").startsWith("vllm/vllm-openai:")).toBe(true);
        expect(sa.servingImage("sglang").startsWith("lmsysorg/sglang:")).toBe(true);
    });

    it("tell a serving runner from a llama.cpp one", () => {
        expect(sa.servingEngineOfImage(sa.servingImage("vllm"))).toBe("vllm");
        expect(sa.servingEngineOfImage(sa.servingImage("sglang"))).toBe("sglang");
        expect(sa.servingEngineOfImage("ghcr.io/ggml-org/llama.cpp:server-cuda")).toBeNull();
        expect(sa.servingEngineOfImage("evil/vllm/vllm-openai:v1")).toBeNull();
    });
});

describe("which machines run them", () => {
    const card = (over: Partial<sa.NvidiaCard> = {}): sa.NvidiaCard => ({ computeCapability: 8.9, driverVersion: "580.95.05", ...over });

    it("needs an NVIDIA card a container can be handed, off a swarm", () => {
        expect(sa.servingRefusal({ cards: [], cardsUsable: true, swarm: false })).toBe("no-nvidia");
        expect(sa.servingRefusal({ cards: [card()], cardsUsable: true, swarm: true })).toBe("swarm");
        expect(sa.servingRefusal({ cards: [card()], cardsUsable: false, swarm: false })).toBe("cards-unusable");
        expect(sa.servingRefusal({ cards: [card()], cardsUsable: true, swarm: false })).toBeNull();
    });

    it("refuses a card before Turing and a driver before R580", () => {
        expect(sa.servingRefusal({ cards: [card(), card({ computeCapability: 7.0 })], cardsUsable: true, swarm: false })).toBe("compute");
        expect(sa.servingRefusal({ cards: [card({ computeCapability: 7.5 })], cardsUsable: true, swarm: false })).toBeNull();
        expect(sa.servingRefusal({ cards: [card({ driverVersion: "570.172.08" })], cardsUsable: true, swarm: false })).toBe("driver");
    });

    it("does not hold what the machine did not report against it", () => {
        expect(sa.servingRefusal({ cards: [{}], cardsUsable: true, swarm: false })).toBeNull();
        expect(sa.servingRefusal({ cards: [card({ computeCapability: null, driverVersion: "garbage" })], cardsUsable: true, swarm: false })).toBeNull();
    });

    it("reads the driver's major version", () => {
        expect(sa.driverMajor("580.95.05")).toBe(580);
        expect(sa.driverMajor(" 595.12 ")).toBe(595);
        expect(sa.driverMajor("N/A")).toBeNull();
        expect(sa.driverMajor(null)).toBeNull();
    });
});

describe("how many cards a model is split across", () => {
    it("is the largest power of two the machine has, with shared memory", () => {
        expect(sa.tensorParallel(1, null, true)).toBe(1);
        expect(sa.tensorParallel(2, null, true)).toBe(2);
        expect(sa.tensorParallel(3, null, true)).toBe(2);
        expect(sa.tensorParallel(8, null, true)).toBe(8);
    });

    it("is one card where the container cannot be given shared memory", () => {
        expect(sa.tensorParallel(4, null, false)).toBe(1);
    });

    it("divides the attention heads when they are known", () => {
        expect(sa.tensorParallel(8, 28, true)).toBe(4);
        expect(sa.tensorParallel(4, 7, true)).toBe(1);
    });
});

describe("the flags", () => {
    it("start vLLM on the snapshot, answering to its reference", () => {
        expect(sa.servingArgs(launch())).toEqual([
            PATH,
            "--host", "0.0.0.0",
            "--port", "8000",
            "--served-model-name", REF,
            "--gpu-memory-utilization", "0.9",
            "--tensor-parallel-size", "1",
            "--max-num-seqs", "16",
            "--max-model-len", "8192"
        ]);
    });

    it("start SGLang's own server, with its own names for the same settings", () => {
        const args = sa.servingArgs(launch({ engine: "sglang", tensorParallel: 2, server: { kvCacheType: "q8_0", parallel: 4 }, load: { seed: 7 } }));
        expect(args.slice(0, 5)).toEqual(["python3", "-m", "sglang.launch_server", "--model-path", PATH]);
        expect(args).toEqual(expect.arrayContaining(["--port", "30000", "--tp-size", "2", "--max-running-requests", "64", "--context-length", "8192", "--kv-cache-dtype", "fp8_e5m2", "--random-seed", "7"]));
    });

    it("clamp every number and quantize the cache to FP8", () => {
        const args = sa.servingArgs(launch({ tensorParallel: 99, context: 10, server: { kvCacheType: "q4_0", parallel: 1000 } }));
        expect(args).toEqual(expect.arrayContaining(["--tensor-parallel-size", "16", "--max-num-seqs", "256", "--max-model-len", "512", "--kv-cache-dtype", "fp8"]));
    });

    it("leave the model's own context when none is set", () => {
        expect(sa.servingArgs(launch({ context: null }))).not.toContain("--max-model-len");
    });

    it("refuse anything that is not a snapshot", () => {
        expect(() => sa.servingArgs(launch({ ref: "hf.co/org/model:Q4_K_M" }))).toThrow();
        expect(() => sa.servingArgs(launch({ ref: "hf.co/../etc@0123456789abcdef0123456789abcdef01234567" }))).toThrow();
    });

    it("are read back for the context a runner was started with", () => {
        expect(sa.servingContext(sa.servingArgs(launch({ context: 32768 })))).toBe(32768);
        expect(sa.servingContext(sa.servingArgs(launch({ engine: "sglang", context: 4096 })))).toBe(4096);
        expect(sa.servingContext(sa.servingArgs(launch({ context: null })))).toBeNull();
    });

    it("work with the server's default settings", () => {
        expect(sa.servingArgs(launch({ server: DEFAULT_ENGINE_SETTINGS })).length).toBeGreaterThan(10);
    });
});

describe("the container", () => {
    const input = { engine: "vllm" as const, project: "polaris-vllm-abc12345", args: ["x"], hostIp: "10.0.0.5", hostPort: 41001, volume: "polaris-ollama-models", shmSizeMb: null };

    it("gets every card, the models volume by name, and one private address", () => {
        const spec = sa.servingSpec(input);
        const service = spec.services[0]!;
        expect(service.image).toBe(sa.servingImage("vllm"));
        expect(service.gpus).toBe("all");
        expect(service.ports).toEqual([{ host: 41001, container: 8000, protocol: "tcp", hostIp: "10.0.0.5" }]);
        expect(service.volumes).toEqual([{ source: "polaris-ollama-models", target: "/models", kind: "volume" }]);
        expect(spec.externalVolumes).toEqual(["polaris-ollama-models"]);
        expect(service.env).toMatchObject({ HF_HUB_OFFLINE: "1" });
        expect(service).not.toHaveProperty("shmSizeMb");
    });

    it("gets shared memory only when asked, within bounds", () => {
        expect(sa.servingSpec({ ...input, shmSizeMb: sa.SHARED_MEMORY_MB }).services[0]!.shmSizeMb).toBe(16384);
        expect(sa.servingSpec({ ...input, shmSizeMb: 10 ** 9 }).services[0]!.shmSizeMb).toBe(65536);
    });

    it("is never published on every address, outside the runner ports, or under a bad name", () => {
        expect(() => sa.servingSpec({ ...input, hostIp: "0.0.0.0" })).toThrow();
        expect(() => sa.servingSpec({ ...input, hostPort: 8000 })).toThrow();
        expect(() => sa.servingSpec({ ...input, project: "Bad Name" })).toThrow();
    });
});

describe("what the output says", () => {
    it("reads each engine's failures into words", () => {
        expect(sa.servingFailureFromOutput("RuntimeError: The NVIDIA driver on your system is too old (found version 12020).")).toBe("driver");
        expect(sa.servingFailureFromOutput("CUDA error: no kernel image is available for execution on the device")).toBe("compute");
        expect(sa.servingFailureFromOutput("ValueError: No available memory for the cache blocks. Try increasing `gpu_memory_utilization`")).toBe("memory");
        expect(sa.servingFailureFromOutput("torch.OutOfMemoryError: CUDA out of memory.")).toBe("memory");
        expect(sa.servingFailureFromOutput("ValueError: Model architectures ['FooForCausalLM'] are not supported for now.")).toBe("architecture");
        expect(sa.servingFailureFromOutput("OSError: [Errno 98] Address already in use")).toBe("port");
        expect(sa.servingFailureFromOutput("RuntimeError: No CUDA GPUs are available")).toBe("gpu");
        expect(sa.servingFailureFromOutput("INFO: started server")).toBeNull();
    });
});
