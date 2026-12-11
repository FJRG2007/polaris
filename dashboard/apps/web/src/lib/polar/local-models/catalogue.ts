/**
 * The models a person's own computers serve (Ollama, LM Studio, vLLM,
 * llama.cpp), as Polar's picker offers them while that computer is online.
 *
 * Polaris never dials those servers: the runner on the computer found them on
 * its own loopback (or a private address the person added there) and runs the
 * turn itself (`chat.turn` with `local`). So there is no address here to guard,
 * only which runner, which server and which model to name.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { isOnline } from "@/lib/computers/computer-service";
import type { PolarProviderOption } from "@/lib/polar/models";

export const LOCAL_MODELS_PROVIDER = "computer-models";

/** The context window assumed for a local model, which no listing reports. */
const LOCAL_CONTEXT_TOKENS = 32_000;

const SERVER_NAMES: Record<core.LocalModelServer, string> = {
    ollama: "Ollama",
    lmstudio: "LM Studio",
    vllm: "vLLM",
    llamacpp: "llama.cpp",
    jan: "Jan",
    gpt4all: "GPT4All",
    koboldcpp: "KoboldCpp",
    localai: "LocalAI",
    textgen: "text-generation-webui",
    tabbyapi: "TabbyAPI",
    aphrodite: "Aphrodite",
    sglang: "SGLang"
};

export interface LocalModelRef {
    readonly runnerId: string;
    readonly server: core.LocalModelServer;
    readonly host: string;
    readonly model: string;
}

/** One model's id in the picker: the runner, server and host, then the model's
 *  own id, which may itself hold `:` or `/`. Pure. */
export function localModelId(ref: LocalModelRef): string {
    return `${ref.runnerId}:${ref.server}:${encodeURIComponent(ref.host)}:${ref.model}`;
}

/** The parts of a picker id, or null when it is not one. Pure. */
export function readLocalModelId(id: string): LocalModelRef | null {
    const first = id.indexOf(":");
    const second = id.indexOf(":", first + 1);
    const third = id.indexOf(":", second + 1);
    if (first < 1 || second < 0 || third < 0) return null;
    const server = id.slice(first + 1, second);
    if (!(core.LOCAL_MODEL_SERVERS as readonly string[]).includes(server)) return null;
    let host: string;
    try {
        host = decodeURIComponent(id.slice(second + 1, third));
    } catch {
        return null;
    }
    const model = id.slice(third + 1);
    if (!host || !model) return null;
    return { runnerId: id.slice(0, first), server: server as core.LocalModelServer, host, model };
}

interface RunnerRow {
    id: string;
    name: string;
    capabilities: unknown;
}

type Served = NonNullable<core.RunnerCapabilities["localModels"]>;
const SERVED_ENTRY = core.runnerCapabilitiesSchema.shape.localModels.unwrap().element;
const SERVED_MODEL = SERVED_ENTRY.shape.models.element;

/** What a runner's stored capabilities say it serves, or nothing. Read entry
 *  by entry: a server kind or a model a newer runner announces and this build
 *  cannot read is left out, not every model of that computer with it. Pure. */
export function servedBy(capabilities: unknown): Served {
    if (!core.runnerHasFeature(capabilities as { features?: string[] } | null, "local-models")) return [];
    const list = (capabilities as { localModels?: unknown } | null)?.localModels;
    if (!Array.isArray(list)) return [];
    const out: Served = [];
    for (const raw of list.slice(0, core.LOCAL_MODEL_LIMITS.servers)) {
        const head = SERVED_ENTRY.omit({ models: true }).safeParse(raw);
        if (!head.success) continue;
        const listed = (raw as { models?: unknown }).models;
        const models = (Array.isArray(listed) ? listed.slice(0, core.LOCAL_MODEL_LIMITS.models) : []).flatMap((model) => {
            const parsed = SERVED_MODEL.safeParse(model);
            return parsed.success ? [parsed.data] : [];
        });
        out.push({ ...head.data, models });
    }
    return out;
}

/** The picker's provider for these online computers, or null when none of
 *  them serves a model. `name` is the reader's word for it. Pure. */
export function localModelsProvider(rows: readonly RunnerRow[], name: string): PolarProviderOption | null {
    const models: PolarProviderOption["models"] = [];
    for (const row of rows) {
        for (const served of servedBy(row.capabilities)) {
            const where = served.host === "loopback" ? row.name : `${row.name} (${served.host})`;
            for (const entry of served.models) {
                models.push({
                    provider: LOCAL_MODELS_PROVIDER,
                    providerName: `${SERVER_NAMES[served.server]} - ${where}`,
                    model: localModelId({ runnerId: row.id, server: served.server, host: served.host, model: entry.id }),
                    name: `${entry.name ?? entry.id} - ${where}`,
                    reasoning: false,
                    attachment: false,
                    contextTokens: LOCAL_CONTEXT_TOKENS,
                    providerContextTokens: null,
                    costInput: null,
                    costOutput: null,
                    inputs: [],
                    releaseDate: null
                });
            }
        }
    }
    return models.length > 0 ? { provider: LOCAL_MODELS_PROVIDER, name, payers: ["own"], models } : null;
}

/** This person's online computers announcing local models. */
export async function localModelRunners(userId: string, now = Date.now()): Promise<RunnerRow[]> {
    const rows = await prisma.agentRunner.findMany({
        where: { userId, relayNode: { not: null } },
        select: { id: true, name: true, relayNode: true, lastSeenAt: true, capabilities: true },
        orderBy: { lastSeenAt: "desc" },
        take: 20
    });
    return rows.filter((row) => isOnline(row, now) && servedBy(row.capabilities).length > 0);
}

/** The server's display name. Pure. */
export function localServerName(server: core.LocalModelServer): string {
    return SERVER_NAMES[server];
}

/** What a turn on a model needs to know about the computer that serves it. */
export interface LocalModelFacts {
    readonly state: "ready" | "offline" | "unreachable" | "model-missing";
    /** The computer's memory and cards, when its runner reports them (`local-install`). */
    readonly hardware: core.LocalHardware | null;
    /** The model's weights in bytes, when its server lists them. */
    readonly sizeBytes: number | null;
}

/** Whether `ref` names a model one of this person's online computers still
 *  announces: a stale pick fails here, before a frame is sent - `offline`
 *  when that computer is not connected, `unreachable` when it no longer finds
 *  that server, `model-missing` when the server no longer lists the model -
 *  and, when it does, what that computer reports about its hardware and the
 *  model's size, from the same read. */
export async function localModelFacts(userId: string, ref: LocalModelRef, now = Date.now()): Promise<LocalModelFacts> {
    const row = await prisma.agentRunner.findFirst({
        where: { id: ref.runnerId, userId, relayNode: { not: null } },
        select: { relayNode: true, lastSeenAt: true, capabilities: true }
    });
    const none = { hardware: null, sizeBytes: null };
    if (!row || !isOnline(row, now)) return { state: "offline", ...none };
    const server = servedBy(row.capabilities).find((served) => served.server === ref.server && served.host === ref.host);
    if (!server) return { state: "unreachable", ...none };
    const entry = server.models.find((model) => model.id === ref.model);
    if (!entry) return { state: "model-missing", ...none };
    const hardware = core.localHardwareSchema.safeParse((row.capabilities as { hardware?: unknown } | null)?.hardware);
    return { state: "ready", hardware: hardware.success ? hardware.data : null, sizeBytes: entry.size && entry.size > 0 ? entry.size : null };
}

/** `localModelFacts`, its state alone. */
export async function localModelState(userId: string, ref: LocalModelRef, now = Date.now()): Promise<LocalModelFacts["state"]> {
    return (await localModelFacts(userId, ref, now)).state;
}
