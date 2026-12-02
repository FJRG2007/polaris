/**
 * The pure half of the models on this deployment's servers: the picker's ids,
 * a server's hardware in the shape the catalog's fit estimate reads, and a
 * pull's progress as Ollama streams it. No database, no network, so each is
 * asserted on its own.
 */

import * as core from "@polaris/core";
import type { GpuReading } from "@/lib/gpu/nvidia";
import type { DrmReport } from "@/lib/gpu/drm";
import { isHfRef } from "@/lib/polar/local-models/hf";
import { isSnapshotRef } from "@/lib/polar/local-models/snapshot-ref";
import type { PolarProviderOption } from "@/lib/polar/models";

/** The picker's provider for the models on the deployment's servers. */
export const SERVER_MODELS_PROVIDER = "server-models";

/** The catalog app that runs one of those model servers. */
export const ENGINE_APP = "polar-models-engine";

export interface ServerModelRef {
    /** The model server's install. */
    readonly engineId: string;
    /** The Ollama tag, `name:tag`, or a Hub model's `hf.co/<repo>:<quant>`. */
    readonly tag: string;
}

/** The namespace of the profiles Polaris creates for a model's load settings
 *  (`local-models/profile.ts`): Polaris's own, never listed as a model. */
export const PROFILE_NAMESPACE = "polaris/";

/** Whether `tag` names a model of a model server: a registry tag or a Hub
 *  model Ollama holds, or a safetensors snapshot vLLM or SGLang runs. Pure. */
export function isModelTag(tag: unknown): tag is string {
    return core.ollamaTagSchema.safeParse(tag).success || isHfRef(tag) || isSnapshotRef(tag);
}

/** Whether `tag` is one of Polaris's profiles rather than a model. Pure. */
export function isProfileTag(tag: string): boolean {
    return tag.startsWith(PROFILE_NAMESPACE);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One model's id in the picker. Pure. */
export function serverModelId(ref: ServerModelRef): string {
    return `${ref.engineId}:${ref.tag}`;
}

/** The parts of a picker id, or null when it is not one. Pure. */
export function readServerModelId(id: string): ServerModelRef | null {
    const split = id.indexOf(":");
    if (split < 0) return null;
    const engineId = id.slice(0, split);
    const tag = id.slice(split + 1);
    if (!UUID.test(engineId) || !isModelTag(tag) || isProfileTag(tag)) return null;
    return { engineId, tag };
}

/** What a server's latest sample and its cards say about it. */
export interface ServerReading {
    readonly memTotalBytes: bigint | number | null;
    readonly diskTotalBytes: bigint | number | null;
    readonly diskUsedBytes: bigint | number | null;
}

const asNumber = (value: bigint | number | null): number | null =>
    value === null ? null : Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Number(value)));

/**
 * A server as the fit estimate reads it, or null before anything has measured
 * its memory. The CPU is not sampled per server, and the estimate never reads
 * it (only memory, cards and disk), so it is left blank. Free disk is the
 * machine's root, where Docker keeps the model volume by default.
 *
 * The cards are NVIDIA's as `nvidia-smi` reads them, then AMD's and Intel's as
 * the kernel reports them (`lib/gpu/drm.ts`): one the processor carries, or
 * an AMD APU, is `unified` and holds no memory of its own; a discrete one its
 * reported memory, or 0 where the driver does not say (Intel on `i915`). Pure.
 */
export function serverHardware(sample: ServerReading | null, gpus: readonly GpuReading[], drm: DrmReport | null = null): core.LocalHardware | null {
    const ram = sample ? asNumber(sample.memTotalBytes) : null;
    if (ram === null || ram === 0) return null;
    const total = asNumber(sample!.diskTotalBytes);
    const used = asNumber(sample!.diskUsedBytes);
    return {
        cpu: { model: "", cores: 1 },
        ramBytes: ram,
        gpus: [
            ...gpus.map((gpu) => ({
                vendor: "nvidia" as const,
                name: gpu.name.slice(0, 120),
                vramBytes: gpu.memoryTotalBytes ?? 0,
                unified: false
            })),
            ...(drm?.cards ?? []).map((card) => ({
                vendor: card.vendor,
                name: card.name.slice(0, 120),
                vramBytes: card.integrated ? 0 : (card.vramBytes ?? 0),
                unified: card.integrated
            }))
        ].slice(0, 8),
        ...(total !== null && used !== null ? { freeDiskBytes: Math.max(0, total - used) } : {})
    };
}

/** Where one pull stands, folded from Ollama's NDJSON lines. */
export interface PullState {
    /** Each layer's size and what has arrived of it, by digest. */
    readonly layers: Readonly<Record<string, { total: number; completed: number }>>;
    readonly done: boolean;
    readonly code?: core.LocalJob["code"];
}

export const PULL_START: PullState = { layers: {}, done: false };

/** Ollama's error text as one of the failures the screen words. Pure. */
export function pullFailure(message: string): NonNullable<core.LocalJob["code"]> {
    const text = message.toLowerCase();
    if (text.includes("does not exist") || text.includes("not found")) return "not-found";
    if (text.includes("no space") || text.includes("disk")) return "disk";
    return "registry";
}

/** One line of `POST /api/pull` folded into the state. A line that is not
 *  JSON is skipped: the stream is Ollama's, not ours. Pure. */
export function readPullLine(state: PullState, line: string): PullState {
    let parsed: { status?: unknown; digest?: unknown; total?: unknown; completed?: unknown; error?: unknown };
    try {
        parsed = JSON.parse(line) as typeof parsed;
    } catch {
        return state;
    }
    if (typeof parsed !== "object" || parsed === null) return state;
    if (typeof parsed.error === "string") return { ...state, code: pullFailure(parsed.error) };
    if (parsed.status === "success") return { ...state, done: true };
    if (typeof parsed.digest === "string" && typeof parsed.total === "number" && parsed.total > 0) {
        const completed = typeof parsed.completed === "number" ? Math.min(parsed.completed, parsed.total) : 0;
        return { ...state, layers: { ...state.layers, [parsed.digest]: { total: parsed.total, completed } } };
    }
    return state;
}

/** A pull as the install rows read it. `paused` is a pull stopped on purpose,
 *  whose layers stay so pulling again resumes. Pure. */
export function pullJob(tag: string, state: PullState, paused = false): core.LocalJob {
    const layers = Object.values(state.layers);
    const total = layers.reduce((sum, layer) => sum + layer.total, 0);
    const received = layers.reduce((sum, layer) => sum + layer.completed, 0);
    const sizes = total > 0 ? { received: Math.round(received), total: Math.round(total) } : {};
    if (state.code) return { kind: "pull", tag, step: "failed", code: state.code };
    if (state.done) return { kind: "pull", tag, step: "done", ...sizes };
    return { kind: "pull", tag, step: paused ? "paused" : "pull", ...sizes };
}

/** The models `GET /api/tags` lists, or none when the body is not that.
 *  Polaris's own profiles are left out: they are a model's settings, not a model. Pure. */
export function readTags(body: unknown): string[] {
    const models = (body as { models?: unknown } | null)?.models;
    if (!Array.isArray(models)) return [];
    return models.flatMap((entry: unknown) => {
        const name = (entry as { name?: unknown } | null)?.name;
        return typeof name === "string" && isModelTag(name) && !isProfileTag(name) ? [name] : [];
    });
}

/** What the picker knows of one model beyond its tag (`/api/show`, its settings). */
export interface TagInfo {
    readonly contextTokens?: number;
    readonly vision?: boolean;
    readonly thinking?: boolean;
    /** An embedding model answers no chat: it is never offered to one. */
    readonly embedding?: boolean;
    /** Offered only while loaded (load on demand off), or hidden by an administrator. */
    readonly hidden?: boolean;
    /** Run by llama.cpp, vLLM or SGLang rather than the server's Ollama. */
    readonly engine?: "llamacpp" | "vllm" | "sglang";
}

/** The engines' own names, as their projects write them. */
const ENGINE_NAMES: Record<NonNullable<TagInfo["engine"]> | "ollama", string> = { ollama: "Ollama", llamacpp: "llama.cpp", vllm: "vLLM", sglang: "SGLang" }; // i18n-ignore product names

/** The context window assumed for a server model, which no listing reports;
 *  the same figure the models on a person's computers are planned with. */
const SERVER_CONTEXT_TOKENS = 32_000;

/** The picker's provider for these model servers' tags, or null when none
 *  lists a model. `name` is the reader's word for it. Pure. */
export function serverModelsProvider(
    entries: readonly {
        engine: { id: string; serverName: string };
        tags: readonly string[];
        info?: Readonly<Record<string, TagInfo>>;
    }[],
    name: string
): PolarProviderOption | null {
    const models: PolarProviderOption["models"] = entries.flatMap(({ engine, tags, info }) =>
        tags.flatMap((tag) => {
            const known = info?.[tag];
            if (known?.embedding || known?.hidden) return [];
            return [
                {
                    provider: SERVER_MODELS_PROVIDER,
                    providerName: `${ENGINE_NAMES[known?.engine ?? "ollama"]} - ${engine.serverName}`,
                    model: serverModelId({ engineId: engine.id, tag }),
                    name: `${tag} - ${engine.serverName}`,
                    reasoning: known?.thinking ?? false,
                    attachment: known?.vision ?? false,
                    contextTokens: known?.contextTokens ?? SERVER_CONTEXT_TOKENS,
                    providerContextTokens: null,
                    costInput: null,
                    costOutput: null,
                    inputs: known?.vision ? ["image"] : [],
                    releaseDate: null
                }
            ];
        })
    );
    return models.length > 0 ? { provider: SERVER_MODELS_PROVIDER, name, payers: ["own"], models } : null;
}
