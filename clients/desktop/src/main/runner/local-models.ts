/**
 * Model servers on this computer (`local-models` in `docs/runner-protocol.md`):
 * Ollama, LM Studio, vLLM, llama.cpp, Jan, GPT4All, KoboldCpp, LocalAI,
 * text-generation-webui, TabbyAPI, Aphrodite and SGLang, found on their
 * standard ports and offered to Polar while this computer is online.
 *
 * The server never names an address to dial. The runner looks on loopback,
 * and on the LAN only at the private IP addresses the person added
 * (`local.config`), each checked here again; a turn naming any other host is
 * refused. Names are not accepted, because a name can resolve anywhere.
 *
 * A turn on Ollama goes to its own `/api/chat`, the one route that takes the
 * context (`num_ctx`) per request; the others take OpenAI's
 * `/v1/chat/completions` with the samplers each one documents
 * (`local-models/params.ts`). A model or server that takes no `tools` is
 * offered them in its prompt instead (`tool-fallback.ts`).
 */

import { isIP } from "node:net";
import type { RunnerFrame, ServerFrame } from "./connection";
import * as protocol from "../../../../../dashboard/packages/core/src/runner-protocol";
import * as params from "../../../../../dashboard/packages/core/src/local-models/params";
import { ToolTextFilter, toolCallText, toolPrompt, toolResponseText } from "./tool-fallback";

type ChatEvent = protocol.RunnerChatEvent;
type ChatTurn = ServerFrame & { type: "chat.turn"; };
export type LocalServer = NonNullable<protocol.RunnerCapabilities["localModels"]>[number];

/** The host value that means this computer. */
export const LOOPBACK = "loopback";

/**
 * Each server's standard port and the path that lists its models. Where two
 * share a port, `ownedBy` tells them apart by the `owned_by` of the models
 * `/v1/models` lists (null: the entries carry none); a listing that matches
 * neither is the first of them in `LOCAL_MODEL_SERVERS`.
 */
export const LOCAL_SERVER_PORTS: Record<protocol.LocalModelServer, { port: number; list: "ollama" | "openai"; ownedBy?: string | null; }> = {
    ollama: { port: 11434, list: "ollama" },
    lmstudio: { port: 1234, list: "openai" },
    vllm: { port: 8000, list: "openai" },
    // `owned_by: "llamacpp"`: llama.cpp's tools/server/server-context.cpp.
    llamacpp: { port: 8080, list: "openai", ownedBy: "llamacpp" },
    // https://docs.jan.ai/desktop/api-server - `http://127.0.0.1:1337/v1`.
    jan: { port: 1337, list: "openai" },
    // https://docs.gpt4all.io/gpt4all_api_server/home.html - `http://localhost:4891/v1`.
    gpt4all: { port: 4891, list: "openai" },
    // https://github.com/LostRuins/koboldcpp/wiki - "By default KoboldCpp uses port 5001".
    koboldcpp: { port: 5001, list: "openai" },
    // https://github.com/mudler/LocalAI/blob/master/core/cli/run.go - `Address` default `:8080`;
    // its `/v1/models` entries are `{id, object}` only (core/schema/openai.go `OpenAIModel`).
    localai: { port: 8080, list: "openai", ownedBy: null },
    // https://github.com/oobabooga/text-generation-webui/wiki/12-%E2%80%90-OpenAI-API - `--api-port`,
    // 5000 by default; `owned_by: "user"` (modules/api/models.py).
    textgen: { port: 5000, list: "openai", ownedBy: "user" },
    // https://github.com/theroyallab/tabbyAPI/blob/main/config_sample.yml - `port: 5000`;
    // `owned_by: "tabbyAPI"` (endpoints/core/types/model.py). Its API keys are on by
    // default, so it answers the listing only where the person turned them off.
    tabbyapi: { port: 5000, list: "openai", ownedBy: "tabbyAPI" },
    // https://github.com/aphrodite-engine/aphrodite-engine - "listens on `http://127.0.0.1:2242` by default".
    aphrodite: { port: 2242, list: "openai" },
    // https://docs.sglang.io/advanced_features/server_arguments.html - `--port` default 30000.
    sglang: { port: 30000, list: "openai" }
};

/** The kinds a server reads, from its `welcome`: those this runner knows, or the base set when it named none. Pure. */
export function readableServers(named: readonly string[] | undefined): protocol.LocalModelServer[] {
    if (!named) return [...protocol.LOCAL_MODEL_SERVERS_BASE];
    return protocol.LOCAL_MODEL_SERVERS.filter((kind) => named.includes(kind));
}

/** Which of the kinds sharing a port a listing is, by its models' `owned_by`. Pure. */
export function serverOfListing(kinds: readonly protocol.LocalModelServer[], body: unknown): protocol.LocalModelServer {
    const raw = (body as { data?: unknown; })?.data;
    const entries = Array.isArray(raw) ? raw.slice(0, protocol.LOCAL_MODEL_LIMITS.models) : [];
    const owners = entries.map((entry) => (entry as { owned_by?: unknown; })?.owned_by);
    const match = kinds.find((kind) => {
        const owned = LOCAL_SERVER_PORTS[kind].ownedBy;
        if (owned === undefined) return false;
        if (owned === null) return owners.length > 0 && owners.every((owner) => owner === undefined);
        return owners.includes(owned);
    });
    return match ?? kinds[0]!;
}

const PROBE_MS = 1500;
const TEXT_MAX = 64_000;
/** The models whose answers about tools and context are remembered. */
const REMEMBERED_MAX = 200;

/** Whether `host` is an IP literal in a private, link-local or unique-local
 *  range. Loopback is not a LAN address and is answered false. Pure. */
export function isPrivateLanHost(host: string): boolean {
    const value = host.trim().toLowerCase();
    if (isIP(value) === 4) {
        const [a, b] = value.split(".").map(Number) as [number, number];
        return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    }
    if (isIP(value) === 6) return /^f[cd][0-9a-f]{0,2}:/.test(value) || /^fe[89ab][0-9a-f]?:/.test(value);
    return false;
}

/** The person's list, kept to private addresses, without repeats. Pure. */
export function cleanLanHosts(hosts: readonly string[]): string[] {
    const kept = hosts.map((host) => host.trim().toLowerCase()).filter(isPrivateLanHost);
    return [...new Set(kept)].slice(0, protocol.LOCAL_MODEL_LIMITS.lanHosts);
}

/** Whether a turn may dial `host`: loopback, or an address the person added. */
export function hostAllowed(host: string, lanHosts: readonly string[]): boolean {
    return host === LOOPBACK || (isPrivateLanHost(host) && cleanLanHosts(lanHosts).includes(host.trim().toLowerCase()));
}

/** The base URL of one server on one host. Pure. */
export function serverUrl(server: protocol.LocalModelServer, host: string): string {
    const address = host === LOOPBACK ? "127.0.0.1" : isIP(host) === 6 ? `[${host}]` : host;
    return `http://${address}:${LOCAL_SERVER_PORTS[server].port}`;
}

/** The models a listing answered, or null when it is not that server's shape. Pure. */
export function readModelList(kind: "ollama" | "openai", body: unknown): { id: string; name?: string; size?: number; }[] | null {
    const raw = kind === "ollama" ? (body as { models?: unknown; })?.models : (body as { data?: unknown; })?.data;
    if (!Array.isArray(raw)) return null;
    const models: { id: string; name?: string; size?: number; }[] = [];
    for (const entry of raw) {
        const id = kind === "ollama" ? (entry as { model?: unknown; name?: unknown; })?.model ?? (entry as { name?: unknown; })?.name : (entry as { id?: unknown; })?.id;
        if (typeof id !== "string" || !id.trim() || id.length > 200) continue;
        // Ollama lists the weights' size, which the fit of a longer context is worked out from.
        const size = kind === "ollama" ? (entry as { size?: unknown; })?.size : undefined;
        models.push({ id, ...(typeof size === "number" && Number.isSafeInteger(size) && size > 0 ? { size } : {}) });
        if (models.length >= protocol.LOCAL_MODEL_LIMITS.models) break;
    }
    return models;
}

/** Every server answering on loopback and the person's LAN addresses. A
 *  server that does not answer within a moment is simply not there. Only the
 *  `kinds` the Polaris server reads are looked for (`readableServers`), and
 *  each port once: what answers on a shared one is told apart by its listing. */
export async function detectLocalServers(
    lanHosts: readonly string[],
    fetcher: typeof fetch = fetch,
    kinds: readonly protocol.LocalModelServer[] = protocol.LOCAL_MODEL_SERVERS_BASE
): Promise<LocalServer[]> {
    const hosts = [LOOPBACK, ...cleanLanHosts(lanHosts)];
    const byPort = new Map<number, protocol.LocalModelServer[]>();
    for (const kind of protocol.LOCAL_MODEL_SERVERS) {
        if (!kinds.includes(kind)) continue;
        const port = LOCAL_SERVER_PORTS[kind].port;
        byPort.set(port, [...(byPort.get(port) ?? []), kind]);
    }
    const probes = hosts.flatMap((host) =>
        [...byPort.values()].map(async (sharing): Promise<LocalServer | null> => {
            const first = sharing[0]!;
            const { list } = LOCAL_SERVER_PORTS[first];
            try {
                const answer = await fetcher(`${serverUrl(first, host)}${list === "ollama" ? "/api/tags" : "/v1/models"}`, {
                    signal: AbortSignal.timeout(PROBE_MS),
                    redirect: "error"
                });
                if (!answer.ok) return null;
                const body: unknown = await answer.json();
                const models = readModelList(list, body);
                const server = sharing.length > 1 ? serverOfListing(sharing, body) : first;
                return models ? { server, host, models } : null;
            } catch {
                return null;
            }
        })
    );
    const found = (await Promise.all(probes)).filter((entry): entry is LocalServer => entry !== null);
    return found.slice(0, protocol.LOCAL_MODEL_LIMITS.servers);
}

/** What one streamed `data:` line of an OpenAI-compatible answer adds. Pure. */
export function readStreamLine(line: string): {
    text?: string;
    reasoning?: string;
    calls?: ToolCallDelta[];
    finish?: "stop" | "length" | "tool-calls";
    usage?: { input: number; output: number; };
} | "done" | null {
    if (!line.startsWith("data:")) return null;
    const data = line.slice(5).trim();
    if (data === "[DONE]") return "done";
    let parsed: unknown;
    try {
        parsed = JSON.parse(data);
    } catch {
        return null;
    }
    const choice = (parsed as { choices?: { delta?: Record<string, unknown>; finish_reason?: unknown; }[]; })?.choices?.[0];
    const delta = choice?.delta ?? {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    const usage = (parsed as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; }; })?.usage;
    const calls = readCallDeltas(delta.tool_calls);
    return {
        ...(typeof delta.content === "string" && delta.content ? { text: delta.content } : {}),
        ...(typeof reasoning === "string" && reasoning ? { reasoning } : {}),
        ...(calls.length > 0 ? { calls } : {}),
        ...(choice?.finish_reason === "length"
            ? { finish: "length" as const }
            : choice?.finish_reason === "tool_calls"
                ? { finish: "tool-calls" as const }
                : choice?.finish_reason
                    ? { finish: "stop" as const }
                    : {}),
        ...(usage && typeof usage.prompt_tokens === "number" && typeof usage.completion_tokens === "number"
            ? { usage: { input: Math.max(0, Math.round(usage.prompt_tokens)), output: Math.max(0, Math.round(usage.completion_tokens)) } }
            : {})
    };
}

/** One piece of a tool call as a stream delta carries it: the first delta of
 *  a call has its id and name, later ones add to its arguments. */
export interface ToolCallDelta {
    readonly index: number;
    readonly id?: string;
    readonly name?: string;
    readonly arguments?: string;
}

function readCallDeltas(raw: unknown): ToolCallDelta[] {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, protocol.LOCAL_MODEL_LIMITS.tools).map((entry, at) => {
        const call = entry as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown; }; };
        const index = typeof call?.index === "number" && Number.isInteger(call.index) && call.index >= 0 ? call.index : at;
        return {
            index,
            ...(typeof call?.id === "string" && call.id ? { id: call.id } : {}),
            ...(typeof call?.function?.name === "string" && call.function.name ? { name: call.function.name } : {}),
            ...(typeof call?.function?.arguments === "string" ? { arguments: call.function.arguments } : {})
        };
    });
}

/** The calls a stream's deltas add up to, as `tool-call` events in order.
 *  Arguments that are not a JSON object become an empty input. Pure. */
export function collectToolCalls(deltas: readonly ToolCallDelta[], turnId: string): ChatEvent[] {
    const byIndex = new Map<number, { id?: string; name: string; args: string; }>();
    for (const delta of deltas) {
        const call = byIndex.get(delta.index) ?? { name: "", args: "" };
        if (delta.id) call.id = delta.id;
        // Some servers repeat the name on every delta; it is never split.
        if (delta.name && call.name !== delta.name) call.name += delta.name;
        if (delta.arguments) call.args += delta.arguments;
        byIndex.set(delta.index, call);
    }
    const events: ChatEvent[] = [];
    for (const [index, call] of [...byIndex.entries()].sort((a, b) => a[0] - b[0])) {
        if (!call.name || events.length >= protocol.LOCAL_MODEL_LIMITS.tools) continue;
        let input: Record<string, unknown> = {};
        try {
            const parsed: unknown = call.args.trim() ? JSON.parse(call.args) : {};
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
        } catch {
            input = {};
        }
        events.push({ kind: "tool-call", callId: (call.id ?? `${turnId}-${index}`).slice(0, 200), name: call.name.slice(0, 200), input });
    }
    return events;
}

/** How a turn's conversation is written: Ollama's own `/api/chat` shape, and
 *  with `fallback` the tools in the system prompt and every earlier call and
 *  result as the text the model writes and reads them in. */
export interface MessageShape {
    readonly native?: "ollama";
    readonly fallback?: boolean;
}

/** A call's input as an object, for Ollama, which takes arguments as one. Pure. */
function inputObject(input: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(input);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/** A turn's conversation in the OpenAI-compatible shape: `local.conversation`
 *  with its tool calls when the server sent one, else the plain messages. Pure. */
export function chatMessages(turn: Pick<ChatTurn, "system" | "messages" | "local">, shape: MessageShape = {}): Record<string, unknown>[] {
    const tools = turn.local?.tools ?? [];
    const fallback = shape.fallback === true && tools.length > 0;
    const systemText = [turn.system ?? "", fallback ? toolPrompt(tools) : ""].filter(Boolean).join("\n\n");
    const system = systemText ? [{ role: "system", content: systemText }] : [];
    const conversation = turn.local?.conversation;
    if (!conversation) return [...system, ...turn.messages.map((message) => ({ role: message.role, content: message.text }))];
    const names = new Map<string, string>();
    for (const message of conversation) if (message.role === "assistant") for (const call of message.calls ?? []) names.set(call.callId, call.name);
    return [
        ...system,
        ...conversation.map((message) => {
            if (message.role === "tool") {
                if (fallback) return { role: "user", content: toolResponseText(names.get(message.callId), message.text) };
                if (shape.native === "ollama") return { role: "tool", content: message.text };
                return { role: "tool", tool_call_id: message.callId, content: message.text };
            }
            if (message.role === "user" || !message.calls?.length) return { role: message.role, content: message.text };
            if (fallback) return { role: "assistant", content: [message.text, ...message.calls.map((call) => toolCallText(call.name, call.input))].filter(Boolean).join("\n") };
            if (shape.native === "ollama") {
                return { role: "assistant", content: message.text, tool_calls: message.calls.map((call) => ({ function: { name: call.name, arguments: inputObject(call.input) } })) };
            }
            return {
                role: "assistant",
                content: message.text || null,
                tool_calls: message.calls.map((call) => ({ id: call.callId, type: "function", function: { name: call.name, arguments: call.input } }))
            };
        })
    ];
}

/** What one line of Ollama's `/api/chat` stream (one JSON object a line) adds. Pure. */
export function readOllamaLine(line: string): {
    text?: string;
    reasoning?: string;
    calls?: { name: string; arguments: string; }[];
    finish?: "stop" | "length";
    usage?: { input: number; output: number; };
} | null {
    if (!line) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(line);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const answer = parsed as { message?: { content?: unknown; thinking?: unknown; tool_calls?: unknown; }; done?: unknown; done_reason?: unknown; prompt_eval_count?: unknown; eval_count?: unknown; };
    const message = answer.message ?? {};
    const calls = (Array.isArray(message.tool_calls) ? message.tool_calls.slice(0, protocol.LOCAL_MODEL_LIMITS.tools) : []).flatMap((entry: unknown) => {
        const fn = (entry as { function?: { name?: unknown; arguments?: unknown; }; })?.function;
        if (typeof fn?.name !== "string" || !fn.name) return [];
        return [{ name: fn.name, arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}) }];
    });
    const done = answer.done === true;
    return {
        ...(typeof message.content === "string" && message.content ? { text: message.content } : {}),
        ...(typeof message.thinking === "string" && message.thinking ? { reasoning: message.thinking } : {}),
        ...(calls.length > 0 ? { calls } : {}),
        ...(done ? { finish: answer.done_reason === "length" ? ("length" as const) : ("stop" as const) } : {}),
        ...(done && typeof answer.prompt_eval_count === "number" && typeof answer.eval_count === "number"
            ? { usage: { input: Math.max(0, Math.round(answer.prompt_eval_count)), output: Math.max(0, Math.round(answer.eval_count)) } }
            : {})
    };
}

/** The context a model was trained for, from Ollama's `/api/show`, or null. Pure. */
export function trainedContextOf(body: unknown): number | null {
    const info = (body as { model_info?: unknown; })?.model_info;
    if (!info || typeof info !== "object") return null;
    for (const [key, value] of Object.entries(info)) {
        if (key.endsWith(".context_length") && typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
    }
    return null;
}

/** The path and body of one turn's request. `trained` caps the context Ollama
 *  is sent at what the model was trained for. Pure. */
export function turnRequest(
    local: NonNullable<ChatTurn["local"]>,
    messages: Record<string, unknown>[],
    withTools: boolean,
    trained: number | null = null
): { path: string; body: Record<string, unknown>; } {
    const { contextLength, ...sampling } = params.readLocalTurnOptions(local.options);
    const tools = withTools && local.tools?.length
        ? local.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))
        : null;
    if (local.server === "ollama") {
        const context = contextLength !== undefined && trained !== null ? Math.max(params.MIN_CONTEXT, Math.min(contextLength, trained)) : contextLength;
        const options = params.ollamaParameters(context !== undefined ? { contextLength: context } : {}, sampling);
        return {
            path: "/api/chat",
            body: { model: local.model, messages, stream: true, ...(tools ? { tools } : {}), ...(Object.keys(options).length > 0 ? { options } : {}) }
        };
    }
    return {
        path: "/v1/chat/completions",
        body: {
            model: local.model,
            messages,
            stream: true,
            stream_options: { include_usage: true },
            ...params.openAiSamplingFields(local.server, sampling),
            ...(tools ? { tools } : {})
        }
    };
}

/** The person's load settings on an Ollama turn, so answering does not undo them. */
export function applyLoadSettings(body: Record<string, unknown>, settings: protocol.ComputerLoadSettings): void {
    if (settings.keepAliveMinutes !== undefined) body.keep_alive = settings.keepAliveMinutes === 0 ? -1 : `${settings.keepAliveMinutes}m`;
    const options = {
        ...(settings.contextLength ? { num_ctx: settings.contextLength } : {}),
        ...(settings.gpuLayers !== undefined ? { num_gpu: settings.gpuLayers } : {})
    };
    if (Object.keys(options).length > 0) body.options = { ...(body.options as object | undefined), ...options };
}

/** Why a server refused a turn, from its status and body. A 400 that names
 *  tools is the server or the model not taking them. Pure. */
export function readRefusal(status: number, body: string): "tools" | "model-missing" | "rate-limited" | "failed" {
    if (status === 429) return "rate-limited";
    if (status === 400 && /\btools?\b|function.?call/i.test(body)) return "tools";
    if (status === 404 || /\bmodel\b.*\b(not found|not loaded|does not exist)\b|\bno models? (is )?loaded\b/i.test(body)) return "model-missing";
    return "failed";
}

export interface LocalChatDeps {
    readonly send: (frame: RunnerFrame) => boolean;
    readonly lanHosts: () => readonly string[];
    readonly fetch?: typeof fetch;
    /** This computer's own engines, for a model on its own Ollama (`computer-engine.ts`). */
    readonly engines?: {
        route(tag: string, context?: number): Promise<{ url: string; key: string; } | null>;
        settingsFor(tag: string): Promise<protocol.ComputerLoadSettings>;
    };
}

/** Polar Chat turns on a model server here, the same `chat.event` stream a
 *  Claude turn sends. With `local.tools` the model may ask for Polaris's
 *  tools; it never runs one, Polaris does and sends the next turn. */
export class LocalChat {
    readonly #turns = new Map<string, AbortController>();
    /** The models that refused `tools`, by server, host and model. */
    readonly #noTools = new Set<string>();
    /** The context each Ollama model was trained for, as `/api/show` said it. */
    readonly #trained = new Map<string, number | null>();

    constructor(private readonly deps: LocalChatDeps) {}

    /** Takes a `chat.turn` that names a local model, and the cancel of one it
     *  holds; anything else is left to the Claude chat. */
    handle(frame: ServerFrame): boolean {
        if (frame.type === "chat.turn" && frame.local) {
            if (!this.#turns.has(frame.turnId)) void this.#run(frame, frame.local);
            return true;
        }
        if (frame.type === "chat.cancel" && this.#turns.has(frame.turnId)) {
            this.#turns.get(frame.turnId)!.abort();
            return true;
        }
        return false;
    }

    cancelAll(): void {
        for (const abort of this.#turns.values()) abort.abort();
    }

    async #run(turn: ChatTurn, local: NonNullable<ChatTurn["local"]>): Promise<void> {
        const abort = new AbortController();
        this.#turns.set(turn.turnId, abort);
        let seq = 0;
        const emit = (event: ChatEvent) => this.deps.send({ type: "chat.event", turnId: turn.turnId, seq: seq++, event });
        try {
            if (!hostAllowed(local.host, this.deps.lanHosts())) return void emit({ kind: "error", code: "not-installed" });
            const fetcher = this.deps.fetch ?? fetch;
            const key = `${local.server}\n${local.host}\n${local.model}`;
            const offered = local.tools ?? [];
            // A model on this computer's Ollama may be set to run on llama.cpp instead.
            const own = local.server === "ollama" && local.host === LOOPBACK ? this.deps.engines : undefined;
            const settings = own ? await own.settingsFor(local.model) : null;
            const routed = own ? await own.route(local.model, params.readLocalTurnOptions(local.options).contextLength) : null;
            const target = routed ? { ...local, server: "llamacpp" as const } : local;
            const native = target.server === "ollama" ? ("ollama" as const) : undefined;
            const wantsContext = native !== undefined && params.readLocalTurnOptions(local.options).contextLength !== undefined;
            const trained = wantsContext ? await this.#trainedContext(key, local, fetcher) : null;
            const ask = (fallback: boolean) => {
                const messages = chatMessages(turn, { ...(native ? { native } : {}), fallback });
                const request = turnRequest(target, messages, !fallback, trained);
                if (settings && !routed) applyLoadSettings(request.body, settings);
                return fetcher(`${routed ? routed.url : serverUrl(local.server, local.host)}${request.path}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", ...(routed ? { Authorization: `Bearer ${routed.key}` } : {}) },
                    body: JSON.stringify(request.body),
                    signal: abort.signal,
                    redirect: "error"
                });
            };
            // A model that refused tools once is offered them in its prompt from then on.
            let fallback = offered.length > 0 && this.#noTools.has(key);
            let answer: Response;
            try {
                answer = await ask(fallback);
                if (offered.length > 0 && !fallback && !answer.ok && readRefusal(answer.status, await answer.clone().text().catch(() => "")) === "tools") {
                    remember(this.#noTools, key);
                    fallback = true;
                    answer = await ask(true);
                }
            } catch {
                return void emit(abort.signal.aborted ? { kind: "finish", reason: "cancelled" } : { kind: "error", code: "unreachable" });
            }
            if (!answer.ok || !answer.body) {
                const refusal = readRefusal(answer.status, await answer.text().catch(() => ""));
                return void emit({ kind: "error", code: refusal === "tools" ? "failed" : refusal });
            }
            // Assigned inside `take`, which the narrowing below cannot see.
            let finish = "stop" as "stop" | "length" | "tool-calls";
            let usage: { input: number; output: number; } | undefined;
            let said = false;
            const calls: ToolCallDelta[] = [];
            const filter = fallback ? new ToolTextFilter() : null;
            const say = (text: string) => {
                const shown = filter ? filter.push(text) : text;
                if (!shown) return;
                said = true;
                emit({ kind: "text", text: shown.slice(0, TEXT_MAX) });
            };
            const take = (line: string) => {
                if (native) {
                    const part = readOllamaLine(line);
                    if (!part) return;
                    if (part.text) say(part.text);
                    if (part.reasoning) emit({ kind: "reasoning", text: part.reasoning.slice(0, TEXT_MAX) });
                    if (part.calls) {
                        const base = calls.length;
                        calls.push(...part.calls.map((call, at) => ({ index: base + at, name: call.name, arguments: call.arguments })));
                    }
                    if (part.finish) finish = part.finish;
                    if (part.usage) usage = part.usage;
                    return;
                }
                const part = readStreamLine(line);
                if (!part || part === "done") return;
                if (part.text) say(part.text);
                if (part.reasoning) emit({ kind: "reasoning", text: part.reasoning.slice(0, TEXT_MAX) });
                if (part.calls) calls.push(...part.calls);
                if (part.finish) finish = part.finish;
                if (part.usage) usage = part.usage;
            };
            const decoder = new TextDecoder();
            let buffered = "";
            const reader = answer.body.getReader();
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
                buffered += decoder.decode(read.value, { stream: true });
                const lines = buffered.split("\n");
                buffered = lines.pop() ?? "";
                for (const line of lines) take(line.trim());
            }
            if (buffered.trim()) take(buffered.trim());
            let asked: ChatEvent[] = collectToolCalls(calls, turn.turnId);
            if (filter) {
                const held = filter.finish(offered, turn.turnId);
                if (held.text) {
                    said = true;
                    emit({ kind: "text", text: held.text.slice(0, TEXT_MAX) });
                }
                asked = held.calls;
                // Only calls that did not read and no words: nothing to show or run.
                if (!said && asked.length === 0 && held.refused > 0) return void emit({ kind: "error", code: "failed" });
            }
            for (const event of asked) emit(event);
            if (asked.length > 0) finish = "tool-calls";
            else if (finish === "tool-calls") finish = "stop";
            emit({ kind: "finish", reason: finish, ...(usage ? { usage } : {}) });
        } catch {
            emit(abort.signal.aborted ? { kind: "finish", reason: "cancelled" } : { kind: "error", code: "failed" });
        } finally {
            this.#turns.delete(turn.turnId);
        }
    }

    /** The context a model on Ollama was trained for, asked once per model. */
    async #trainedContext(key: string, local: NonNullable<ChatTurn["local"]>, fetcher: typeof fetch): Promise<number | null> {
        if (this.#trained.has(key)) return this.#trained.get(key) ?? null;
        let trained: number | null = null;
        try {
            const answer = await fetcher(`${serverUrl(local.server, local.host)}/api/show`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ model: local.model }),
                signal: AbortSignal.timeout(PROBE_MS * 2),
                redirect: "error"
            });
            if (answer.ok) trained = trainedContextOf(await answer.json());
        } catch {
            // Not asked again until it answers: the turn goes on without a cap.
            return null;
        }
        remember(this.#trained, key, trained);
        return trained;
    }
}

/** Adds to a bounded memory, the oldest entry leaving first. */
function remember<V>(memory: Set<string> | Map<string, V>, key: string, value?: V): void {
    memory.delete(key);
    if (memory instanceof Map) memory.set(key, value as V);
    else memory.add(key);
    if (memory.size > REMEMBERED_MAX) {
        const oldest = memory.keys().next().value;
        if (oldest !== undefined) memory.delete(oldest);
    }
}
