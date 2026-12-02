/**
 * The pure half of running a model with llama.cpp: which image, which GGUF
 * file, which flags, the container that runs them, whether a draft model may
 * pair with a model, and what `llama-server` says about itself (`/metrics`,
 * the end of its output) in words the screen can say.
 *
 * One `llama-server` runs per loaded model, with every setting a command-line
 * flag: no preset file has to reach the container, so the same container
 * starts on this machine and on another server alike. The flags are handed to
 * the container as an argument array, never through a shell, and every value
 * in them is a number clamped here, a fixed word, or a path this module built
 * from a checked hash - nothing a person typed reaches the command whole.
 *
 * Flag names are those of the pinned build's server README
 * (`tools/server/README.md` at `LLAMA_BUILD`), where `--draft-max` became
 * `--spec-draft-n-max` and mmap/mlock became `--load-mode`.
 *
 * Pure: imports only types and other pure modules.
 */

import { isIP } from "node:net";
import { shortHash, type ComposeSpec } from "@polaris/deploy";
import { isHfRef, readHfRef } from "./hf";
import type { EngineSettings, KvCacheType, LoadParams } from "./params";

/** The published llama.cpp build the images are pinned to, two weeks old or more when chosen. */
export const LLAMA_BUILD = "b12352";
export const LLAMA_IMAGE_REPO = "ghcr.io/ggml-org/llama.cpp";

/**
 * The image variants Polaris starts, each the pinned build's own published tag:
 *
 * - `cuda` where the machine's NVIDIA cards can be handed to a container (the
 *   same check a GPU app passes);
 * - `rocm` for an AMD card ROCm was compiled for (`ROCM_TARGETS`), on an x86
 *   machine whose kernel exposes `/dev/kfd` - the faster of the two there;
 * - `vulkan` for every other AMD card and every Intel one, through `/dev/dri`
 *   (Mesa's RADV and ANV are in the image);
 * - `cpu` everywhere else.
 *
 * Each was checked against the registry for `LLAMA_BUILD` (ghcr.io answers its
 * manifest): `server-rocm` is built for amd64 only, the others for arm64 too.
 */
export type LlamaVariant = "cpu" | "cuda" | "vulkan" | "rocm";

const VARIANT_TAG: Record<LlamaVariant, string> = {
    cpu: "server",
    cuda: "server-cuda",
    vulkan: "server-vulkan",
    rocm: "server-rocm"
};

/**
 * The ROCm targets the pinned build's `server-rocm` image was compiled for:
 * `ROCM_DOCKER_ARCH` in `.devops/rocm.Dockerfile` at `LLAMA_BUILD`. A card
 * outside it loads nothing on ROCm, so it runs on Vulkan instead.
 */
export const ROCM_TARGETS: readonly string[] = ["gfx908", "gfx90a", "gfx942", "gfx1030", "gfx1100", "gfx1101", "gfx1102", "gfx1150", "gfx1151", "gfx1200", "gfx1201"];

/**
 * Each variant's manifest digest at `LLAMA_BUILD`, so a tag moved on the
 * registry never changes what runs. Read from ghcr.io (the multi-arch index
 * `docker-content-digest`); the images are published by ggml-org/llama.cpp's
 * own release workflow, the project's only official registry.
 */
const VARIANT_DIGEST: Record<LlamaVariant, string> = {
    cpu: "sha256:998e17af1ae710081e5a6e6db962f29dd81db31b33eccf281f1767ff0f7729c7",
    cuda: "sha256:972893f6c06ff28bca0d49ea5871941c67ccc2882a2acb0c501e01df3f5fb60e",
    vulkan: "sha256:e3fa0455f7674b00ddc38a2ecb2f4f323ba4dbbcad9b0a886edfe977ddbc7b0c",
    rocm: "sha256:f70f0546dc932db9db3046a3a60342121ca01e733e2c333523f65a258bb21d65"
};

/** The image of one variant, pinned by tag and digest. Pure. */
export function llamaImage(variant: LlamaVariant): string {
    return `${LLAMA_IMAGE_REPO}:${VARIANT_TAG[variant]}-${LLAMA_BUILD}@${VARIANT_DIGEST[variant]}`;
}

/** The variant an image is, from its tag; the CPU build for anything else. Pure. */
export function variantOfImage(image: string): LlamaVariant {
    const tag = image.startsWith(`${LLAMA_IMAGE_REPO}:`) ? image.slice(LLAMA_IMAGE_REPO.length + 1) : "";
    const found = (Object.keys(VARIANT_TAG) as LlamaVariant[]).find((variant) => variant !== "cpu" && tag.startsWith(`${VARIANT_TAG[variant]}-`));
    return found ?? "cpu";
}

/** What a machine's AMD and Intel cards allow, as `lib/gpu/drm.ts` read them. */
export interface DriAccess {
    /** Cards with a driver and a render node: what `/dev/dri` hands over. */
    readonly cards: readonly { readonly vendor: "amd" | "intel"; readonly renderGid: number | null }[];
    /** `/dev/kfd` exists. */
    readonly kfd: boolean;
    /** The AMD cards' ROCm targets. */
    readonly gfxTargets: readonly string[];
    /** `uname -m`. */
    readonly arch: string | null;
    /** The machine's container engine takes device nodes: plain compose, and a host daemon that says so. */
    readonly devicesAllowed: boolean;
}

export interface LlamaPlacement {
    readonly variant: LlamaVariant;
    /** Set when a card is there and llama.cpp cannot have it. */
    readonly note: "card-unused" | null;
    /** The device nodes the container is handed (`/dev/dri`, `/dev/kfd`). */
    readonly devices: readonly string[];
    /** The host groups that own them, where known. */
    readonly groupAdd: readonly number[];
}

/** Whether ROCm suits this machine: x86, `/dev/kfd`, and every AMD card a target the image was built for. Pure. */
export function rocmFits(dri: Pick<DriAccess, "cards" | "kfd" | "gfxTargets" | "arch">): boolean {
    if (!dri.kfd || (dri.arch !== "x86_64" && dri.arch !== "amd64")) return false;
    if (!dri.cards.some((card) => card.vendor === "amd") || dri.gfxTargets.length === 0) return false;
    return dri.gfxTargets.every((target) => ROCM_TARGETS.includes(target));
}

/**
 * The variant a server runs, the devices its container gets and, when a card
 * is left unused, why. NVIDIA first where it can be handed over, then an AMD
 * or Intel card through `/dev/dri` - on ROCm where it fits and has not just
 * failed there (`avoidRocm`), on Vulkan otherwise - and the processor last,
 * which the screen says whenever a card was there. Pure.
 */
export function variantFor(
    gpus: readonly { readonly vendor: string }[],
    cardsUsable: boolean,
    dri: DriAccess | null = null,
    avoidRocm = false
): LlamaPlacement {
    if (gpus.some((gpu) => gpu.vendor === "nvidia") && cardsUsable) return { variant: "cuda", note: null, devices: [], groupAdd: [] };
    if (dri && dri.devicesAllowed && dri.cards.length > 0) {
        const groupAdd = [...new Set(dri.cards.map((card) => card.renderGid).filter((gid): gid is number => gid !== null && gid > 0 && gid <= 65_535))].slice(0, 8);
        if (!avoidRocm && rocmFits(dri)) return { variant: "rocm", note: null, devices: ["/dev/kfd", "/dev/dri"], groupAdd };
        return { variant: "vulkan", note: null, devices: ["/dev/dri"], groupAdd };
    }
    // A card is there and llama.cpp cannot have it: said, never silently slower.
    const present = gpus.length > 0 || (dri?.cards.length ?? 0) > 0;
    return { variant: "cpu", note: present ? "card-unused" : null, devices: [], groupAdd: [] };
}

/** Why a card is left unused, when it can be told: the words the screen picks. */
export type CardUnusedReason = "swarm" | "update" | "driver";

/**
 * Why llama.cpp cannot have a server's card, when it is one of the reasons a
 * person can act on: a swarm stack takes no devices, the host daemon on this
 * machine predates `gpuDevices` (the Update in Settings brings it), or the
 * card is there with no kernel driver - so no render node - on that machine.
 * Null for anything else, which the screen words in general. Pure.
 */
export function cardUnusedReason(input: {
    readonly swarm: boolean;
    readonly daemonTooOld: boolean;
    /** AMD and Intel cards with a render node. */
    readonly usableCards: number;
    /** Every AMD and Intel card found, with a driver or not. */
    readonly cards: number;
}): CardUnusedReason | null {
    if (input.swarm) return "swarm";
    if (input.usableCards > 0 && input.daemonTooOld) return "update";
    if (input.cards > 0 && input.usableCards === 0) return "driver";
    return null;
}

// ---- the GGUF file -----------------------------------------------------------------

/** Where the model server's models volume is mounted in a llama-server container. */
export const OLLAMA_MOUNT = "/ollama";
/** Where Ollama keeps a blob, as its `/api/show` modelfile names it. */
const OLLAMA_BLOB = /^\/root\/\.ollama\/models\/blobs\/sha256-([0-9a-f]{64})$/;

/** A blob's digest from its path in Ollama's container, or null for any other path. Pure. */
export function blobDigest(path: string): string | null {
    return OLLAMA_BLOB.exec(path)?.[1] ?? null;
}

/** The path of a blob inside a llama-server container. Only ever built from a digest. Pure. */
export function blobPath(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("not a digest");
    return `${OLLAMA_MOUNT}/models/blobs/sha256-${digest}`;
}

/**
 * The GGUF files one model is, from the modelfile Ollama's `/api/show` answers:
 * its first `FROM` is the weights, a second one the vision projector. A path
 * that is not one of Ollama's own blobs is refused rather than mounted -
 * whatever a modelfile says, nothing outside the models volume is read. Pure.
 */
export function ggufFilesOf(modelfile: unknown): { model: string; projector: string | null; digest: string } | null {
    if (typeof modelfile !== "string") return null;
    const sources = modelfile
        .split("\n")
        .slice(0, 400)
        .map((line) => /^FROM\s+(\S+)\s*$/i.exec(line.trim())?.[1] ?? null)
        .filter((path): path is string => path !== null);
    const digest = sources[0] ? blobDigest(sources[0]) : null;
    if (!digest) return null;
    const projector = sources[1] ? blobDigest(sources[1]) : null;
    return { model: blobPath(digest), projector: projector ? blobPath(projector) : null, digest };
}

// ---- the flags -----------------------------------------------------------------------

/** The port llama-server listens on inside its container. */
export const LLAMA_PORT = 8080;

export interface LlamaLaunch {
    /** The weights, as `ggufFilesOf` built it. */
    readonly model: string;
    readonly projector: string | null;
    /** The name the server answers to: the model's Hub reference. */
    readonly alias: string;
    readonly load: LoadParams;
    /** The server's own settings, for what the model leaves unset. */
    readonly server: Pick<EngineSettings, "flashAttention" | "kvCacheType" | "parallel">;
    /** The context one answer gets, already clamped to the model and the machine. */
    readonly context: number;
    readonly draft: { readonly model: string } | null;
    readonly embedding: boolean;
    /** Cards were handed to the container. */
    readonly gpu: boolean;
}

const clampInt = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.trunc(value)));
const clampNum = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const PATH = new RegExp(`^${OLLAMA_MOUNT}/models/blobs/sha256-[0-9a-f]{64}$`);

/** The `--load-mode` the two switches mean, or null to leave llama.cpp's own (`auto`). Pure. */
export function loadMode(load: Pick<LoadParams, "useMmap" | "useMlock">): "mmap" | "mlock" | "mmap+mlock" | "none" | null {
    const { useMmap, useMlock } = load;
    if (useMlock) return useMmap === false ? "mlock" : "mmap+mlock";
    if (useMmap === false) return "none";
    if (useMmap === true && useMlock === false) return "mmap";
    return null;
}

/**
 * Every flag one llama-server is started with, as an argument array. Each
 * number is clamped again here - the schema checked it once, and a row
 * written by anything else must not reach a command line unchecked - and a
 * path or alias that is not the shape this module builds throws. Pure.
 */
export function llamaArgs(launch: LlamaLaunch): string[] {
    if (!PATH.test(launch.model)) throw new Error("the model is not a file of the models volume");
    if (launch.projector !== null && !PATH.test(launch.projector)) throw new Error("the projector is not a file of the models volume");
    if (launch.draft && !PATH.test(launch.draft.model)) throw new Error("the draft model is not a file of the models volume");
    if (!isHfRef(launch.alias)) throw new Error("not a model name");
    const { load, server } = launch;
    const parallel = clampInt(server.parallel, 1, 16);
    // Each slot keeps the whole context, as Ollama's parallel answers do.
    const context = clampInt(launch.context, 512, 1_048_576);
    const args = [
        "--host", "0.0.0.0",
        "--port", String(LLAMA_PORT),
        "--model", launch.model,
        "--alias", launch.alias,
        "--ctx-size", String(Math.min(context * parallel, 4 * 1_048_576)),
        "--parallel", String(parallel),
        "--jinja",
        "--metrics",
        "--no-webui"
    ];
    if (launch.projector) args.push("--mmproj", launch.projector);
    if (launch.embedding) args.push("--embedding");
    if (load.gpuLayers !== undefined && launch.gpu) {
        args.push("--n-gpu-layers", load.gpuLayers < 0 ? "all" : String(clampInt(load.gpuLayers, 0, 1024)));
    } else if (!launch.gpu) {
        args.push("--n-gpu-layers", "0");
    }
    if (load.threads !== undefined) args.push("--threads", String(clampInt(load.threads, 1, 512)));
    if (load.batchSize !== undefined) args.push("--batch-size", String(clampInt(load.batchSize, 16, 16_384)));
    if (load.seed !== undefined && load.seed >= 0) args.push("--seed", String(clampInt(load.seed, 0, 2_147_483_647)));
    if (load.ropeFreqBase !== undefined && Number.isFinite(load.ropeFreqBase)) args.push("--rope-freq-base", String(clampNum(load.ropeFreqBase, 1, 100_000_000)));
    if (load.ropeFreqScale !== undefined && Number.isFinite(load.ropeFreqScale)) args.push("--rope-freq-scale", String(clampNum(load.ropeFreqScale, 0.001, 100)));
    const mode = loadMode(load);
    if (mode) args.push("--load-mode", mode);
    const flash = load.flashAttention ?? server.flashAttention;
    args.push("--flash-attn", flash);
    // A quantized V cache needs flash attention; with it off both stay f16.
    const kv: KvCacheType = flash === "off" ? "f16" : (load.kvCacheType ?? server.kvCacheType);
    args.push("--cache-type-k", kv, "--cache-type-v", kv);
    if (launch.draft) {
        const most = clampInt(load.draftMax ?? 16, 1, 64);
        const fewest = Math.min(most, clampInt(load.draftMin ?? 0, 0, 64));
        args.push(
            "--spec-type", "draft-simple",
            "--spec-draft-model", launch.draft.model,
            "--spec-draft-n-max", String(most),
            "--spec-draft-n-min", String(fewest)
        );
        if (!launch.gpu) args.push("--spec-draft-ngl", "0");
    }
    return args;
}

// ---- the container -------------------------------------------------------------------

/** The host ports runners are published on: outside the 20000-39999 apps derive theirs from. */
export const RUNNER_PORTS = { start: 41_000, end: 41_999 } as const;

/** The first runner port not taken, or null when every one is. Pure. */
export function pickRunnerPort(taken: ReadonlySet<number>, preferred?: number): number | null {
    if (preferred !== undefined && preferred >= RUNNER_PORTS.start && preferred <= RUNNER_PORTS.end && !taken.has(preferred)) return preferred;
    for (let port = RUNNER_PORTS.start; port <= RUNNER_PORTS.end; port += 1) if (!taken.has(port)) return port;
    return null;
}

/** The compose project (and container) of one model's runner. Pure. */
export function runnerProject(engineId: string, tag: string): string {
    return `polaris-llama-${shortHash(`${engineId}\n${tag}`, 8)}`;
}

/**
 * The container one runner is: the pinned image with its flags as the command,
 * the model server's models volume mounted by its exact name and never owned
 * (taking a runner down never touches the models), and its port published on
 * one private address only - loopback on another server, reached over SSH.
 * Pure.
 */
export function llamaSpec(input: {
    readonly project: string;
    readonly image: string;
    readonly args: readonly string[];
    readonly hostIp: string;
    readonly hostPort: number;
    /** The models volume's exact name on that machine. */
    readonly volume: string;
    /** NVIDIA's cards are handed over (`gpus: all`). */
    readonly gpu: boolean;
    /** AMD and Intel cards, as device nodes and the groups that own them (`variantFor`). */
    readonly devices?: readonly string[];
    readonly groupAdd?: readonly number[];
}): ComposeSpec {
    if (isIP(input.hostIp) === 0 || input.hostIp === "0.0.0.0" || input.hostIp === "::") throw new Error("a runner is published on one address");
    if (!Number.isInteger(input.hostPort) || input.hostPort < RUNNER_PORTS.start || input.hostPort > RUNNER_PORTS.end) throw new Error("not a runner port");
    if (!input.image.startsWith(`${LLAMA_IMAGE_REPO}:`)) throw new Error("not a llama.cpp image");
    return {
        project: input.project,
        services: [
            {
                name: input.project,
                image: input.image,
                pullPolicy: "missing",
                env: {},
                ports: [{ host: input.hostPort, container: LLAMA_PORT, protocol: "tcp", hostIp: input.hostIp }],
                volumes: [{ source: input.volume, target: OLLAMA_MOUNT, kind: "volume" }],
                labels: { "polaris.role": "polar-llama" },
                command: [...input.args],
                networks: [],
                // A model that cannot load fails the same way every time: twice is enough to tell.
                restart: "on-failure:2",
                ...(input.gpu ? { gpus: "all" as const } : {}),
                ...(input.devices && input.devices.length > 0 ? { devices: [...input.devices] } : {}),
                ...(input.devices && input.devices.length > 0 && input.groupAdd && input.groupAdd.length > 0 ? { groupAdd: [...input.groupAdd] } : {})
            }
        ],
        volumes: [],
        networks: [],
        externalVolumes: [input.volume]
    };
}

// ---- a draft model --------------------------------------------------------------------

export interface DraftFacts {
    readonly tag: string;
    /** The GGUF architecture, `general.architecture`. */
    readonly architecture: string | null;
    readonly sizeBytes: number;
    /** Tokens in its vocabulary, when the model says. */
    readonly vocab: number | null;
    /** Its file is one llama.cpp may read (`ggufFilesOf`). */
    readonly runnable: boolean;
}

export type DraftVerdict =
    | { readonly ok: true; readonly warning: "name" | "vocab-unknown" | null }
    | { readonly ok: false; readonly reason: "same" | "not-gguf" | "larger" | "architecture" | "vocab" };

/** The family a Hub name starts with: `qwen2.5` of `Qwen2.5-Coder-7B-Instruct-GGUF`. Pure. */
export function familyOf(tag: string): string | null {
    const ref = readHfRef(tag);
    const name = (ref?.repo.split("/")[1] ?? "").toLowerCase();
    const first = /^[a-z]+[-_]?\d*(?:\.\d+)?/.exec(name)?.[0] ?? null;
    return first ? first.replace(/[-_]/g, "") : null;
}

/**
 * Whether `draft` may draft for `main`. llama.cpp checks the two vocabularies
 * itself and refuses a pair that differs, so what is refused here is what it
 * would refuse - another architecture, a vocabulary of another size, a draft
 * no smaller than the model - and what cannot be told from here is allowed
 * with a warning: an unknown vocabulary, or names of different families. Pure.
 */
export function draftVerdict(main: DraftFacts, draft: DraftFacts): DraftVerdict {
    if (main.tag === draft.tag) return { ok: false, reason: "same" };
    if (!draft.runnable) return { ok: false, reason: "not-gguf" };
    if (draft.sizeBytes <= 0 || draft.sizeBytes >= main.sizeBytes) return { ok: false, reason: "larger" };
    if (!main.architecture || !draft.architecture || main.architecture !== draft.architecture) return { ok: false, reason: "architecture" };
    // llama.cpp allows a small difference (added tokens), not a different tokenizer.
    if (main.vocab !== null && draft.vocab !== null && Math.abs(main.vocab - draft.vocab) > 128) return { ok: false, reason: "vocab" };
    if (main.vocab === null || draft.vocab === null) return { ok: true, warning: "vocab-unknown" };
    const family = familyOf(main.tag);
    return { ok: true, warning: family !== null && family === familyOf(draft.tag) ? null : "name" };
}

/** The architecture and vocabulary size `/api/show`'s `model_info` reports. Pure. */
export function vocabOf(info: unknown): { architecture: string | null; vocab: number | null } {
    if (typeof info !== "object" || info === null) return { architecture: null, vocab: null };
    const entries = info as Record<string, unknown>;
    const architecture = typeof entries["general.architecture"] === "string" ? (entries["general.architecture"] as string).slice(0, 40) : null;
    const size = architecture ? entries[`${architecture}.vocab_size`] : undefined;
    const tokens = entries["tokenizer.ggml.tokens"];
    const vocab = typeof size === "number" && size > 0 ? size : Array.isArray(tokens) && tokens.length > 0 ? tokens.length : null;
    return { architecture, vocab };
}

// ---- what llama-server says ------------------------------------------------------------

export interface LlamaMetrics {
    readonly draftedTokens: number | null;
    readonly acceptedTokens: number | null;
    /** Accepted of drafted, 0-1, once anything was drafted. */
    readonly acceptance: number | null;
    readonly predictedPerSecond: number | null;
    readonly promptPerSecond: number | null;
    readonly processing: number | null;
}

/** `/metrics` (Prometheus text) as the screen reads it. Unknown lines are skipped. Pure. */
export function readLlamaMetrics(text: string): LlamaMetrics {
    const values = new Map<string, number>();
    for (const line of text.split("\n").slice(0, 2000)) {
        if (!line || line.startsWith("#")) continue;
        const match = /^(llamacpp:[a-z_]+)(?:\{[^}]*\})?\s+([-+0-9.eE]+|NaN)\s*$/.exec(line.trim());
        if (!match) continue;
        const value = Number(match[2]);
        if (Number.isFinite(value) && !values.has(match[1]!)) values.set(match[1]!, value);
    }
    const read = (name: string) => values.get(`llamacpp:${name}`) ?? null;
    const drafted = read("spec_decode_num_draft_tokens_total");
    const accepted = read("spec_decode_num_accepted_tokens_total");
    const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);
    return {
        draftedTokens: drafted,
        acceptedTokens: accepted,
        acceptance: drafted && drafted > 0 && accepted !== null ? Math.min(1, Math.max(0, accepted / drafted)) : null,
        predictedPerSecond: round(read("predicted_tokens_seconds")),
        promptPerSecond: round(read("prompt_tokens_seconds")),
        processing: read("requests_processing")
    };
}

/** Why a runner stopped, in a word the screen says. Never a log line. */
/** `compute` and `driver` are vLLM and SGLang runners: a card too old, a driver too old (`serving-args.ts`). */
export const RUNNER_FAILURES = ["memory", "load", "architecture", "draft", "port", "gpu", "image", "exited", "start", "file", "compute", "driver"] as const;
export type RunnerFailure = (typeof RUNNER_FAILURES)[number];

/** What the end of llama-server's output says went wrong, or null when it says nothing known. Pure. */
export function failureFromOutput(text: string): RunnerFailure | null {
    const lower = text.toLowerCase();
    if (/out of memory|outofdevicememory|out of device memory|cudamalloc failed|hipmalloc failed|failed to allocate|unable to allocate|std::bad_alloc|mlock failed|cannot allocate memory/.test(lower)) return "memory";
    if (/unknown model architecture|unsupported model architecture/.test(lower)) return "architecture";
    if (/draft.*(not compatible|vocab)|vocab.*(mismatch|not compatible)|failed to load draft/.test(lower)) return "draft";
    if (/address already in use|couldn't bind|could not bind/.test(lower)) return "port";
    // The card was handed over and its runtime could not use it: ROCm without a kernel or a build for the card, Vulkan without a driver.
    if (/hiperror|rocblas error|no rocm-capable device|hsa_status_error|failed to initialize vulkan|ggml_vulkan: no devices found|vk::.*error(initializationfailed|incompatibledriver)/.test(lower)) return "gpu";
    if (/no such file|failed to open|cannot open/.test(lower)) return "file";
    if (/failed to load model|error loading model|unable to load model/.test(lower)) return "load";
    return null;
}

/** What starting the container answered, in a word. Pure. */
export function failureFromStart(message: string): RunnerFailure {
    const lower = message.toLowerCase();
    if (/device driver|nvidia|gpu|capabilities|\/dev\/(dri|kfd)|custom device|error gathering device information/.test(lower)) return "gpu";
    if (/pull|manifest|not found: manifest|registry|denied|tls handshake|i\/o timeout/.test(lower)) return "image";
    if (/port is already allocated|address already in use/.test(lower)) return "port";
    return "start";
}

/** A container's state from `docker inspect`, whichever of its shapes arrives. Pure. */
export function containerState(inspect: unknown): { running: boolean; exited: boolean; oom: boolean } {
    const entry = Array.isArray(inspect) ? inspect[0] : inspect;
    const state = ((entry ?? {}) as { State?: unknown }).State as { Status?: unknown; Running?: unknown; OOMKilled?: unknown } | undefined;
    const status = typeof state?.Status === "string" ? state.Status : "";
    return {
        running: state?.Running === true || status === "running",
        exited: status === "exited" || status === "dead",
        oom: state?.OOMKilled === true
    };
}
