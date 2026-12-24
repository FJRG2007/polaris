/**
 * The pure half of llama.cpp on a model server: the image per card, the GGUF
 * file a modelfile names (and nothing outside the models volume), every flag
 * clamped and handed over as an argument array, the container it runs in,
 * the draft pairing rule, and what llama-server says read into words.
 */

import { describe, expect, it } from "vitest";
import * as la from "@/lib/polar/local-models/llama-args";
import { DEFAULT_ENGINE_SETTINGS } from "@/lib/polar/local-models/params";

const DIGEST = "a".repeat(64);
const DRAFT_DIGEST = "b".repeat(64);
const PROJ_DIGEST = "c".repeat(64);
const MODEL = la.blobPath(DIGEST);
const TAG = "hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M";

const launch = (over: Partial<la.LlamaLaunch> = {}): la.LlamaLaunch => ({
    model: MODEL,
    projector: null,
    alias: TAG,
    load: {},
    server: DEFAULT_ENGINE_SETTINGS,
    context: 8192,
    draft: null,
    embedding: false,
    gpu: true,
    ...over
});

const flag = (args: readonly string[], name: string): string | undefined => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
};

describe("the image", () => {
    const NONE = { devices: [], groupAdd: [] };
    const dri = (over: Partial<la.DriAccess> = {}): la.DriAccess => ({
        cards: [{ vendor: "amd", renderGid: 992 }],
        kfd: true,
        gfxTargets: ["gfx1100"],
        arch: "x86_64",
        devicesAllowed: true,
        ...over
    });

    it("is pinned to one published build, one tag per variant", () => {
        expect(la.llamaImage("cuda")).toBe(`ghcr.io/ggml-org/llama.cpp:server-cuda-${la.LLAMA_BUILD}`);
        expect(la.llamaImage("cpu")).toBe(`ghcr.io/ggml-org/llama.cpp:server-${la.LLAMA_BUILD}`);
        expect(la.llamaImage("vulkan")).toBe(`ghcr.io/ggml-org/llama.cpp:server-vulkan-${la.LLAMA_BUILD}`);
        expect(la.llamaImage("rocm")).toBe(`ghcr.io/ggml-org/llama.cpp:server-rocm-${la.LLAMA_BUILD}`);
        expect(la.LLAMA_BUILD).toMatch(/^b\d+$/);
        for (const variant of ["cpu", "cuda", "vulkan", "rocm"] as const) expect(la.variantOfImage(la.llamaImage(variant))).toBe(variant);
        expect(la.variantOfImage("nginx:server-cuda-1")).toBe("cpu");
    });

    it("picks CUDA for NVIDIA, Vulkan or ROCm for AMD, Vulkan for Intel, the processor for none", () => {
        expect(la.variantFor([{ vendor: "nvidia" }], true)).toEqual({ variant: "cuda", note: null, ...NONE });
        expect(la.variantFor([], false)).toEqual({ variant: "cpu", note: null, ...NONE });
        expect(la.variantFor([], false, null)).toEqual({ variant: "cpu", note: null, ...NONE });
        // AMD with a card ROCm was built for, /dev/kfd and an x86 machine: ROCm, with both nodes.
        expect(la.variantFor([{ vendor: "amd" }], false, dri())).toEqual({ variant: "rocm", note: null, devices: ["/dev/kfd", "/dev/dri"], groupAdd: [992] });
        // ...anything less is Vulkan, /dev/dri alone.
        const vulkan = { variant: "vulkan", note: null, devices: ["/dev/dri"], groupAdd: [992] };
        expect(la.variantFor([{ vendor: "amd" }], false, dri({ gfxTargets: ["gfx1010"] }))).toEqual(vulkan);
        expect(la.variantFor([{ vendor: "amd" }], false, dri({ gfxTargets: ["gfx1100", "gfx906"] }))).toEqual(vulkan);
        expect(la.variantFor([{ vendor: "amd" }], false, dri({ gfxTargets: [] }))).toEqual(vulkan);
        expect(la.variantFor([{ vendor: "amd" }], false, dri({ kfd: false }))).toEqual(vulkan);
        expect(la.variantFor([{ vendor: "amd" }], false, dri({ arch: "aarch64" }))).toEqual(vulkan);
        expect(la.variantFor([{ vendor: "amd" }], false, dri(), true)).toEqual(vulkan);
        expect(la.variantFor([{ vendor: "intel" }], false, dri({ cards: [{ vendor: "intel", renderGid: null }], kfd: false, gfxTargets: [] }))).toEqual({
            variant: "vulkan",
            note: null,
            devices: ["/dev/dri"],
            groupAdd: []
        });
        // NVIDIA that can be handed over wins over an Intel iGPU beside it.
        expect(la.variantFor([{ vendor: "nvidia" }, { vendor: "intel" }], true, dri({ cards: [{ vendor: "intel", renderGid: 44 }] })).variant).toBe("cuda");
    });

    it("hands over each render group once, at most eight, and never a bad one", () => {
        const cards = [44, 44, 992, 0, 70_000, null, 1, 2, 3, 4, 5, 6, 7].map((renderGid) => ({ vendor: "amd" as const, renderGid }));
        expect(la.variantFor([], false, dri({ cards, kfd: false })).groupAdd).toEqual([44, 992, 1, 2, 3, 4, 5, 6]);
    });

    it("runs on the CPU, and says so, where a card is there but cannot be handed over", () => {
        expect(la.variantFor([{ vendor: "nvidia" }], false)).toEqual({ variant: "cpu", note: "card-unused", ...NONE });
        expect(la.variantFor([{ vendor: "amd" }], true)).toEqual({ variant: "cpu", note: "card-unused", ...NONE });
        expect(la.variantFor([{ vendor: "intel" }], true)).toEqual({ variant: "cpu", note: "card-unused", ...NONE });
        // A swarm stack, or a host daemon too old for devices.
        expect(la.variantFor([{ vendor: "amd" }], false, dri({ devicesAllowed: false }))).toEqual({ variant: "cpu", note: "card-unused", ...NONE });
        // A card with no driver has no render node: nothing to hand over.
        expect(la.variantFor([{ vendor: "amd" }], false, dri({ cards: [] }))).toEqual({ variant: "cpu", note: "card-unused", ...NONE });
    });

    it("knows the ROCm targets of the pinned build", () => {
        expect(la.ROCM_TARGETS).toContain("gfx1100");
        expect(la.ROCM_TARGETS).toContain("gfx90a");
        expect(la.ROCM_TARGETS).not.toContain("gfx906");
        expect(la.rocmFits({ cards: [{ vendor: "intel", renderGid: null }], kfd: true, gfxTargets: ["gfx1100"], arch: "x86_64" })).toBe(false);
        expect(la.rocmFits({ cards: [{ vendor: "amd", renderGid: null }], kfd: true, gfxTargets: ["gfx942"], arch: "amd64" })).toBe(true);
    });

    it("says why a card is unused when a person can act on it", () => {
        expect(la.cardUnusedReason({ swarm: true, daemonTooOld: false, usableCards: 1, cards: 1 })).toBe("swarm");
        expect(la.cardUnusedReason({ swarm: false, daemonTooOld: true, usableCards: 1, cards: 1 })).toBe("update");
        expect(la.cardUnusedReason({ swarm: false, daemonTooOld: true, usableCards: 0, cards: 1 })).toBe("driver");
        expect(la.cardUnusedReason({ swarm: false, daemonTooOld: false, usableCards: 0, cards: 1 })).toBe("driver");
        expect(la.cardUnusedReason({ swarm: false, daemonTooOld: false, usableCards: 0, cards: 0 })).toBeNull();
    });

    it("reads a card its runtime could not use as the card's fault, not the model's", () => {
        expect(la.failureFromOutput("ggml_vulkan: No devices found.")).toBe("gpu");
        expect(la.failureFromOutput("rocBLAS error: Cannot read TensileLibrary.dat: Illegal seek for GPU arch : gfx1010")).toBe("gpu");
        expect(la.failureFromOutput("ggml_cuda_init: failed: hipErrorNoBinaryForGpu")).toBe("gpu");
        expect(la.failureFromOutput("ggml_vulkan: Device memory allocation failed: vk::Device::allocateMemory: ErrorOutOfDeviceMemory")).toBe("memory");
        expect(la.failureFromStart('error gathering device information while adding custom device "/dev/kfd": no such file or directory')).toBe("gpu");
        expect(la.failureFromStart("Error response from daemon: error gathering device information")).toBe("gpu");
    });
});

describe("the GGUF file", () => {
    it("is the first FROM of Ollama's modelfile, the projector its second", () => {
        const modelfile = `# Modelfile generated by "ollama show"\nFROM /root/.ollama/models/blobs/sha256-${DIGEST}\nFROM /root/.ollama/models/blobs/sha256-${PROJ_DIGEST}\nTEMPLATE {{ .Prompt }}`;
        expect(la.ggufFilesOf(modelfile)).toEqual({ model: `/ollama/models/blobs/sha256-${DIGEST}`, projector: `/ollama/models/blobs/sha256-${PROJ_DIGEST}`, digest: DIGEST });
    });

    it("refuses any path that is not one of Ollama's own blobs", () => {
        for (const path of [
            "/etc/passwd",
            `/root/.ollama/models/blobs/sha256-${DIGEST}/../../../../etc/shadow`,
            `/root/.ollama/models/blobs/sha256-${DIGEST.slice(1)}`,
            `/root/.ollama/models/blobs/sha256-${DIGEST.toUpperCase()}`,
            `/models/blobs/sha256-${DIGEST}`,
            `qwen3:8b`
        ]) {
            expect(la.ggufFilesOf(`FROM ${path}`)).toBeNull();
        }
        expect(la.ggufFilesOf(null)).toBeNull();
        expect(() => la.blobPath("../x")).toThrow();
    });
});

describe("the flags", () => {
    it("are an argument array with each setting as its own flag", () => {
        const args = la.llamaArgs(
            launch({
                load: { gpuLayers: 33, threads: 8, batchSize: 512, seed: 42, ropeFreqBase: 1_000_000, ropeFreqScale: 0.5, flashAttention: "on", kvCacheType: "q8_0" }
            })
        );
        expect(Array.isArray(args)).toBe(true);
        expect(flag(args, "--model")).toBe(MODEL);
        expect(flag(args, "--alias")).toBe(TAG);
        expect(flag(args, "--host")).toBe("0.0.0.0");
        expect(flag(args, "--port")).toBe("8080");
        expect(flag(args, "--ctx-size")).toBe("8192");
        expect(flag(args, "--parallel")).toBe("1");
        expect(flag(args, "--n-gpu-layers")).toBe("33");
        expect(flag(args, "--threads")).toBe("8");
        expect(flag(args, "--batch-size")).toBe("512");
        expect(flag(args, "--seed")).toBe("42");
        expect(flag(args, "--rope-freq-base")).toBe("1000000");
        expect(flag(args, "--rope-freq-scale")).toBe("0.5");
        expect(flag(args, "--flash-attn")).toBe("on");
        expect(flag(args, "--cache-type-k")).toBe("q8_0");
        expect(flag(args, "--cache-type-v")).toBe("q8_0");
        expect(args).toEqual(expect.arrayContaining(["--jinja", "--metrics", "--no-webui"]));
        // Nothing is one string a shell would split.
        for (const part of args) expect(part).not.toMatch(/\s/);
    });

    it("clamps every number again, whatever row it came from", () => {
        const args = la.llamaArgs(
            launch({
                context: 99_999_999,
                server: { ...DEFAULT_ENGINE_SETTINGS, parallel: 400 },
                load: { gpuLayers: 5000, threads: 100_000, batchSize: 1, ropeFreqScale: 1e9, ropeFreqBase: -5, seed: 9e15, draftMax: 1000, draftMin: 500 },
                draft: { model: la.blobPath(DRAFT_DIGEST) }
            })
        );
        expect(flag(args, "--parallel")).toBe("16");
        expect(Number(flag(args, "--ctx-size"))).toBeLessThanOrEqual(4 * 1_048_576);
        expect(flag(args, "--n-gpu-layers")).toBe("1024");
        expect(flag(args, "--threads")).toBe("512");
        expect(flag(args, "--batch-size")).toBe("16");
        expect(flag(args, "--rope-freq-scale")).toBe("100");
        expect(flag(args, "--rope-freq-base")).toBe("1");
        expect(flag(args, "--seed")).toBe("2147483647");
        expect(flag(args, "--spec-draft-n-max")).toBe("64");
        expect(flag(args, "--spec-draft-n-min")).toBe("64");
    });

    it("gives each parallel answer the whole context", () => {
        const args = la.llamaArgs(launch({ context: 8192, server: { ...DEFAULT_ENGINE_SETTINGS, parallel: 4 } }));
        expect(flag(args, "--ctx-size")).toBe(String(8192 * 4));
    });

    it("refuses a path, a projector or a draft outside the models volume, and a name that is not a Hub model", () => {
        expect(() => la.llamaArgs(launch({ model: "/etc/passwd" }))).toThrow();
        expect(() => la.llamaArgs(launch({ model: `${MODEL} --rpc evil:1` }))).toThrow();
        expect(() => la.llamaArgs(launch({ projector: "/root/x.gguf" }))).toThrow();
        expect(() => la.llamaArgs(launch({ draft: { model: "/tmp/draft.gguf" } }))).toThrow();
        expect(() => la.llamaArgs(launch({ alias: "x; rm -rf /" }))).toThrow();
        expect(() => la.llamaArgs(launch({ alias: "a,b" }))).toThrow();
    });

    it("maps mmap and mlock onto --load-mode, and leaves llama.cpp's own when unset", () => {
        expect(la.loadMode({})).toBeNull();
        expect(la.loadMode({ useMlock: true })).toBe("mmap+mlock");
        expect(la.loadMode({ useMlock: true, useMmap: false })).toBe("mlock");
        expect(la.loadMode({ useMmap: false })).toBe("none");
        expect(la.loadMode({ useMmap: true, useMlock: false })).toBe("mmap");
        expect(flag(la.llamaArgs(launch({ load: { useMlock: true } })), "--load-mode")).toBe("mmap+mlock");
        expect(la.llamaArgs(launch()).includes("--load-mode")).toBe(false);
    });

    it("keeps the KV cache at f16 with flash attention off, and takes the server's when the model sets none", () => {
        const off = la.llamaArgs(launch({ load: { flashAttention: "off", kvCacheType: "q4_0" } }));
        expect(flag(off, "--cache-type-k")).toBe("f16");
        expect(flag(off, "--cache-type-v")).toBe("f16");
        const inherited = la.llamaArgs(launch({ server: { ...DEFAULT_ENGINE_SETTINGS, flashAttention: "on", kvCacheType: "q8_0" } }));
        expect(flag(inherited, "--flash-attn")).toBe("on");
        expect(flag(inherited, "--cache-type-v")).toBe("q8_0");
    });

    it("drafts with the draft model only when one is given", () => {
        expect(la.llamaArgs(launch()).some((part) => part.startsWith("--spec"))).toBe(false);
        const args = la.llamaArgs(launch({ draft: { model: la.blobPath(DRAFT_DIGEST) }, load: { draftMax: 8, draftMin: 2 } }));
        expect(flag(args, "--spec-type")).toBe("draft-simple");
        expect(flag(args, "--spec-draft-model")).toBe(la.blobPath(DRAFT_DIGEST));
        expect(flag(args, "--spec-draft-n-max")).toBe("8");
        expect(flag(args, "--spec-draft-n-min")).toBe("2");
    });

    it("puts nothing on a card without one, all of it with -1, and serves embeddings and vision when the model is that", () => {
        expect(flag(la.llamaArgs(launch({ gpu: false, load: { gpuLayers: 20 } })), "--n-gpu-layers")).toBe("0");
        // "As many as fit" is the build's own fit, never every layer regardless.
        expect(flag(la.llamaArgs(launch({ load: { gpuLayers: -1 } })), "--n-gpu-layers")).toBe("auto");
        expect(la.llamaArgs(launch()).includes("--n-gpu-layers")).toBe(false);
        expect(la.llamaArgs(launch({ embedding: true }))).toContain("--embedding");
        expect(flag(la.llamaArgs(launch({ projector: la.blobPath(PROJ_DIGEST) })), "--mmproj")).toBe(la.blobPath(PROJ_DIGEST));
    });

    it("leaves a mixture of experts' expert tensors to --fit: no tensor override, which would make it abort", () => {
        for (const load of [{ gpuLayers: -1 }, {}]) {
            const args = la.llamaArgs(launch({ load }));
            for (const name of ["--n-cpu-moe", "-ncmoe", "--cpu-moe", "-cmoe", "--override-tensor", "-ot", "--fit"]) expect(args).not.toContain(name);
        }
    });
});

describe("the container", () => {
    const spec = (over: Partial<Parameters<typeof la.llamaSpec>[0]> = {}) =>
        la.llamaSpec({
            project: la.runnerProject("engine", TAG),
            image: la.llamaImage("cuda"),
            args: la.llamaArgs(launch()),
            hostIp: "172.17.0.1",
            hostPort: 41_000,
            volume: "polaris-abcd1234_models",
            gpu: true,
            ...over
        });

    it("mounts the models volume by its exact name, never owning it, and publishes on one private address", () => {
        const built = spec();
        expect(built.externalVolumes).toEqual(["polaris-abcd1234_models"]);
        expect(built.volumes).toEqual([]);
        const service = built.services[0]!;
        expect(service.volumes).toEqual([{ source: "polaris-abcd1234_models", target: "/ollama", kind: "volume" }]);
        expect(service.ports).toEqual([{ host: 41_000, container: 8080, protocol: "tcp", hostIp: "172.17.0.1" }]);
        expect(service.command).toEqual(la.llamaArgs(launch()));
        expect(service.entrypoint).toBeUndefined();
        expect(service.gpus).toBe("all");
        expect(service.name).toBe(built.project);
        expect(built.project).toMatch(/^polaris-llama-[0-9a-f]{8}$/);
    });

    it("hands an AMD or Intel card over as its device nodes and groups, never as an NVIDIA request", () => {
        const built = spec({ image: la.llamaImage("rocm"), gpu: false, devices: ["/dev/kfd", "/dev/dri"], groupAdd: [992] });
        const service = built.services[0]!;
        expect(service.devices).toEqual(["/dev/kfd", "/dev/dri"]);
        expect(service.groupAdd).toEqual([992]);
        expect(service.gpus).toBeUndefined();
        // No devices, no groups: nothing extra on the CPU build, and no group without a node.
        const plain = spec({ image: la.llamaImage("cpu"), gpu: false, devices: [], groupAdd: [992] }).services[0]!;
        expect(plain.devices).toBeUndefined();
        expect(plain.groupAdd).toBeUndefined();
        const vulkan = spec({ image: la.llamaImage("vulkan"), gpu: false, devices: ["/dev/dri"] }).services[0]!;
        expect(vulkan.devices).toEqual(["/dev/dri"]);
        expect(vulkan.groupAdd).toBeUndefined();
    });

    it("asks for no card on the CPU build", () => {
        expect(spec({ gpu: false, image: la.llamaImage("cpu") }).services[0]!.gpus).toBeUndefined();
    });

    it("refuses every interface, a port outside the runners' range, and another image", () => {
        expect(() => spec({ hostIp: "0.0.0.0" })).toThrow();
        expect(() => spec({ hostIp: "::" })).toThrow();
        expect(() => spec({ hostIp: "example.com" })).toThrow();
        expect(() => spec({ hostPort: 8080 })).toThrow();
        expect(() => spec({ image: "evil/image:latest" })).toThrow();
    });

    it("picks a free runner port, keeping its own when it can", () => {
        expect(la.pickRunnerPort(new Set())).toBe(41_000);
        expect(la.pickRunnerPort(new Set([41_000, 41_001]))).toBe(41_002);
        expect(la.pickRunnerPort(new Set([41_000]), 41_500)).toBe(41_500);
        expect(la.pickRunnerPort(new Set([41_500]), 41_500)).toBe(41_000);
        const all = new Set<number>();
        for (let port = la.RUNNER_PORTS.start; port <= la.RUNNER_PORTS.end; port += 1) all.add(port);
        expect(la.pickRunnerPort(all)).toBeNull();
    });

    it("names one project per model and server", () => {
        expect(la.runnerProject("e1", TAG)).toBe(la.runnerProject("e1", TAG));
        expect(la.runnerProject("e1", TAG)).not.toBe(la.runnerProject("e2", TAG));
    });
});

describe("a draft model", () => {
    const main: la.DraftFacts = { tag: TAG, architecture: "qwen2", sizeBytes: 4.7e9, vocab: 152_064, runnable: true };
    const draft = (over: Partial<la.DraftFacts>): la.DraftFacts => ({
        tag: "hf.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF:Q8_0",
        architecture: "qwen2",
        sizeBytes: 0.5e9,
        vocab: 151_936,
        runnable: true,
        ...over
    });

    it("pairs a smaller model of the same architecture and vocabulary", () => {
        expect(la.draftVerdict(main, draft({}))).toEqual({ ok: true, warning: null });
    });

    it("refuses what llama.cpp would refuse", () => {
        expect(la.draftVerdict(main, draft({ tag: TAG }))).toEqual({ ok: false, reason: "same" });
        expect(la.draftVerdict(main, draft({ runnable: false }))).toEqual({ ok: false, reason: "not-gguf" });
        expect(la.draftVerdict(main, draft({ sizeBytes: 5e9 }))).toEqual({ ok: false, reason: "larger" });
        expect(la.draftVerdict(main, draft({ architecture: "llama" }))).toEqual({ ok: false, reason: "architecture" });
        expect(la.draftVerdict(main, draft({ architecture: null }))).toEqual({ ok: false, reason: "architecture" });
        expect(la.draftVerdict(main, draft({ vocab: 32_000 }))).toEqual({ ok: false, reason: "vocab" });
    });

    it("allows with a warning what cannot be told from here", () => {
        expect(la.draftVerdict(main, draft({ vocab: null }))).toEqual({ ok: true, warning: "vocab-unknown" });
        expect(la.draftVerdict(main, draft({ tag: "hf.co/someone/TinyThing-0.5B-GGUF:Q8_0" }))).toEqual({ ok: true, warning: "name" });
    });

    it("reads a family from the start of a Hub name", () => {
        expect(la.familyOf("hf.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M")).toBe("qwen2.5");
        expect(la.familyOf("hf.co/unsloth/Llama-3.2-1B-Instruct-GGUF:Q4_K_M")).toBe("llama3.2");
        expect(la.familyOf("qwen3:8b")).toBeNull();
    });

    it("reads the architecture and vocabulary Ollama reports", () => {
        expect(la.vocabOf({ "general.architecture": "qwen2", "qwen2.vocab_size": 152_064 })).toEqual({ architecture: "qwen2", vocab: 152_064 });
        expect(la.vocabOf({ "general.architecture": "llama", "tokenizer.ggml.tokens": ["a", "b"] })).toEqual({ architecture: "llama", vocab: 2 });
        expect(la.vocabOf({ "general.architecture": "llama" })).toEqual({ architecture: "llama", vocab: null });
        expect(la.vocabOf(null)).toEqual({ architecture: null, vocab: null });
    });
});

describe("what llama-server says", () => {
    it("reads speed and the draft acceptance rate from /metrics", () => {
        const text = [
            "# HELP llamacpp:predicted_tokens_seconds Average generation throughput in tokens/s.",
            "# TYPE llamacpp:predicted_tokens_seconds gauge",
            "llamacpp:predicted_tokens_seconds 52.94494935437416",
            "llamacpp:prompt_tokens_seconds 812.3",
            "llamacpp:requests_processing 1",
            "llamacpp:spec_decode_num_draft_tokens_total 297",
            "llamacpp:spec_decode_num_accepted_tokens_total 171",
            "garbage line",
            "llamacpp:spec_decode_num_accepted_tokens_per_pos_total{pos=\"0\"} 90"
        ].join("\n");
        const metrics = la.readLlamaMetrics(text);
        expect(metrics.predictedPerSecond).toBe(52.9);
        expect(metrics.promptPerSecond).toBe(812.3);
        expect(metrics.processing).toBe(1);
        expect(metrics.acceptance).toBeCloseTo(171 / 297, 5);
    });

    it("has no acceptance rate before anything was drafted", () => {
        expect(la.readLlamaMetrics("llamacpp:spec_decode_num_draft_tokens_total 0\n").acceptance).toBeNull();
        expect(la.readLlamaMetrics("").acceptance).toBeNull();
    });

    it("turns the end of its output into a word, never the line itself", () => {
        expect(la.failureFromOutput("ggml_backend_cuda_buffer_type_alloc_buffer: allocating 9000 MiB on device 0: cudaMalloc failed: out of memory")).toBe("memory");
        expect(la.failureFromOutput("llama_model_load: error loading model: unknown model architecture: 'foo'")).toBe("architecture");
        expect(la.failureFromOutput("common_speculative_are_compatible: draft model vocab type must match target model to use speculation")).toBe("draft");
        expect(la.failureFromOutput("couldn't bind HTTP server socket, hostname: 0.0.0.0, port: 8080")).toBe("port");
        expect(la.failureFromOutput("gguf_init_from_file: failed to open GGUF file '/ollama/models/blobs/sha256-x'")).toBe("file");
        expect(la.failureFromOutput("srv load_model: failed to load model")).toBe("load");
        expect(la.failureFromOutput("all good")).toBeNull();
        expect(la.failureFromStart("could not select device driver \"nvidia\" with capabilities: [[gpu]]")).toBe("gpu");
        expect(la.failureFromStart("Error response from daemon: manifest unknown")).toBe("image");
        expect(la.failureFromStart("Bind for 172.17.0.1:41000 failed: port is already allocated")).toBe("port");
        expect(la.failureFromStart("something else")).toBe("start");
    });

    it("reads a container's state from either shape docker inspect gives", () => {
        expect(la.containerState([{ State: { Status: "running", Running: true } }])).toEqual({ running: true, exited: false, oom: false });
        expect(la.containerState({ State: { Status: "exited", OOMKilled: true } })).toEqual({ running: false, exited: true, oom: true });
        expect(la.containerState(null)).toEqual({ running: false, exited: false, oom: false });
    });
});
