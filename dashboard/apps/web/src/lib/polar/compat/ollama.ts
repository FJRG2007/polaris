/**
 * An Ollama server in front of Polar's routing, for the clients that only
 * speak Ollama (Open WebUI, Enchanted, Obsidian's local-model plugins, the
 * `ollama` libraries). It lives at `/api/ollama` - `/api` itself is Polaris's
 * own - so a client's base URL is the origin plus `/api/ollama`, and it calls
 * `/api/ollama/api/chat`, `/api/ollama/api/tags` and so on, exactly the paths
 * it would call on Ollama. A client that cannot send a header takes the URL
 * token form, `/api/ollama/t/<token>`.
 *
 * Off unless an administrator turned it on (`gateway/settings.ts`), and off
 * answers 404 as if nothing were there. On, every call still needs a Polaris
 * API key with `polar.use` (`Authorization: Bearer`, which Ollama's own
 * libraries send from `OLLAMA_API_KEY`) or a URL token; `loopback` further
 * keeps it to clients on this server.
 */

import { originIp } from "@polaris/core";
import { compatCaller, urlTokenOf, type CompatCaller } from "@/lib/polar/compat/auth";
import { compatError, isCompatError, type CompatError } from "@/lib/polar/compat/errors";
import { embeddingInputs, embeddingModelFor, runEmbeddings } from "@/lib/polar/compat/embeddings";
import { completionMessages } from "@/lib/polar/compat/completions";
import { TIER_MODEL_IDS } from "@/lib/polar/compat/route-model";
import { allFrames, answerFrames, openCall, prepareCall, readJsonBody, withRouteHeaders, type CompatCall, type WireWriter } from "@/lib/polar/compat/run";
import { streamBody } from "@/lib/polar/compat/stream-body";
import { textTokens } from "@/lib/polar/compat/tokens";
import {
    OLLAMA_VERSION,
    OllamaWriter,
    aggregateOllama,
    formatMessage,
    imageParts,
    ndjsonLine,
    ollamaChatSchema,
    ollamaEmbeddingsSchema,
    ollamaEmbedSchema,
    ollamaErrorResponse,
    ollamaGenerateSchema,
    ollamaModelId,
    ollamaOptions,
    ollamaReasoning,
    ollamaShowSchema,
    ollamaToModelMessages,
    ollamaToolsOf,
    type OllamaLine
} from "@/lib/polar/compat/ollama-wire";
import { gatewaySettings, type OllamaMode } from "@/lib/polar/gateway/settings";
import { polarCatalogue, type PolarProviderOption } from "@/lib/polar/models";
import { appCatalogue } from "@/lib/polar/gateway/app-resolve";
import { createHash } from "node:crypto";
import type { ModelMessage } from "ai";

/** Whether an address is this machine's own. Pure. */
export function isLoopbackAddress(address: string | undefined): boolean {
    if (!address) return false;
    const bare = address.trim().replace(/^\[|\]$/g, "").replace(/^::ffff:/i, "");
    return bare === "::1" || /^127(?:\.\d{1,3}){3}$/.test(bare) || bare === "localhost";
}

// i18n-ignore: what a Go server answers for nothing, so a client reads it as absent.
const NOT_HERE = () => Response.json({ error: "404 page not found" }, { status: 404 });

/** The caller of an Ollama route, the 404 of a switched-off emulation, or why not. */
export async function ollamaCaller(request: Request): Promise<CompatCaller | CompatError | "off"> {
    const mode: OllamaMode = (await gatewaySettings()).ollama.mode;
    if (mode === "off") return "off";
    if (mode === "loopback" && !isLoopbackAddress(originIp(request.headers))) {
        return compatError("permission_error", "The Ollama address only answers clients on the Polaris server itself.");
    }
    if (!urlTokenOf(request.url) && !request.headers.get("authorization") && !request.headers.get("x-api-key")) {
        return compatError("authentication_error", "Send a Polaris API key as a Bearer token, or use a URL token address.");
    }
    return compatCaller(request);
}

type Handler = (request: Request, caller: CompatCaller) => Promise<Response>;

/** A route behind the mode and the key. */
export function ollamaRoute(handler: Handler) {
    return async (request: Request): Promise<Response> => {
        const caller = await ollamaCaller(request);
        if (caller === "off") return NOT_HERE();
        if (isCompatError(caller)) return ollamaErrorResponse(caller);
        return handler(request, caller);
    };
}

/** A model's tag entry. Pure. */
function tagOf(name: string, family: string, released: string | null) {
    const at = released && !Number.isNaN(Date.parse(released)) ? new Date(released) : new Date(0);
    return {
        name,
        model: name,
        modified_at: at.toISOString(),
        size: 0,
        digest: createHash("sha256").update(name).digest("hex"),
        details: {
            parent_model: "",
            format: "api",
            family,
            families: [family],
            parameter_size: "",
            quantization_level: ""
        }
    };
}

/** Every model this person can address, as `/api/tags` lists them. Pure. */
export function ollamaTags(options: readonly PolarProviderOption[]) {
    return {
        models: [
            ...TIER_MODEL_IDS.map((tier) => tagOf(tier.id, "polaris", null)),
            ...options.flatMap((provider) =>
                provider.models.map((model) => tagOf(`${provider.provider}/${model.model}`, provider.provider, model.releaseDate))
            )
        ]
    };
}

export const listTags = ollamaRoute(async (_request, caller) =>
    Response.json(ollamaTags(appCatalogue(caller.profile?.app, await polarCatalogue(caller.userId, caller.access))))
);

export const version = ollamaRoute(async () => Response.json({ version: OLLAMA_VERSION }));

export const showModel = ollamaRoute(async (request, caller) => {
    const body = await readJsonBody(request, ollamaShowSchema);
    if (isCompatError(body)) return ollamaErrorResponse(body);
    const name = ollamaModelId(body.model ?? body.name ?? "");
    const options = appCatalogue(
        caller.profile?.app,
        await polarCatalogue(caller.userId, caller.access)
    );
    const tier = TIER_MODEL_IDS.find((entry) => entry.id === name);
    const slash = name.indexOf("/");
    const provider = slash > 0 ? options.find((entry) => entry.provider === name.slice(0, slash)) : undefined;
    const model = provider?.models.find((entry) => entry.model === name.slice(slash + 1));
    if (!tier && !model) return ollamaErrorResponse(compatError("not_found_error", `model '${name}' not found`));
    const family = model?.provider ?? "polaris";
    const capabilities = ["completion", "tools", ...(model?.attachment ? ["vision"] : []), ...(model?.reasoning || tier ? ["thinking"] : [])];
    return Response.json({
        modelfile: "",
        parameters: "",
        template: "{{ .Prompt }}",
        details: tagOf(name, family, model?.releaseDate ?? null).details,
        model_info: {
            "general.architecture": family,
            [`${family}.context_length`]: model?.contextTokens ?? 0
        },
        capabilities,
        modified_at: new Date(0).toISOString()
    });
});

/** The answer as lines: streamed as NDJSON (Ollama's default) or folded. */
async function answer(
    call: CompatCall,
    kind: "chat" | "generate",
    stream: boolean,
    thinking: boolean,
    model: string
): Promise<Response> {
    const prepared = await prepareCall(call);
    if (isCompatError(prepared)) return ollamaErrorResponse(prepared);
    const opened = await openCall(call, prepared);
    if (isCompatError(opened)) return ollamaErrorResponse(opened);
    const writer = new OllamaWriter({
        model,
        kind,
        inputTokens: Math.max(1, textTokens(JSON.stringify(call.messages))),
        thinking
    });
    const wire: WireWriter<OllamaLine> = {
        start: () => writer.start(),
        part: (part) => writer.part(part),
        finish: (finish) => writer.finish({ finishReason: finish.finishReason, usage: finish.totalUsage }),
        error: (error) => writer.error(error)
    };
    const frames = answerFrames(opened, wire);
    if (stream) {
        // No keep-alive line: an NDJSON reader parses every line it gets.
        const lines = new Response(streamBody(frames, ndjsonLine, ""), {
            headers: { "content-type": "application/x-ndjson", "cache-control": "no-cache", "x-accel-buffering": "no" }
        });
        return withRouteHeaders(lines, opened);
    }
    const folded = aggregateOllama(await allFrames(frames), kind);
    if ("error" in folded) return Response.json(folded, { status: 502 });
    return withRouteHeaders(Response.json(folded), opened);
}

export const chat = ollamaRoute(async (request, caller) => {
    const body = await readJsonBody(request, ollamaChatSchema, caller);
    if (isCompatError(body)) return ollamaErrorResponse(body);
    const messages = ollamaToModelMessages(body.messages);
    const format = formatMessage(body.format);
    if (!messages.some((message) => message.role !== "system")) {
        // Ollama answers an empty chat by loading the model.
        return Response.json({
            model: body.model,
            created_at: new Date().toISOString(),
            message: { role: "assistant", content: "" },
            done_reason: "load",
            done: true
        });
    }
    const call: CompatCall = {
        caller,
        model: ollamaModelId(body.model),
        reasoning: ollamaReasoning(body.think),
        messages: format ? [format, ...messages] : messages,
        tools: ollamaToolsOf(body.tools),
        ...ollamaOptions(body.options),
        signal: request.signal,
        headers: request.headers
    };
    return answer(call, "chat", body.stream !== false, body.think !== false && body.think !== undefined, body.model);
});

export const generate = ollamaRoute(async (request, caller) => {
    const body = await readJsonBody(request, ollamaGenerateSchema, caller);
    if (isCompatError(body)) return ollamaErrorResponse(body);
    if (!body.prompt && !body.suffix) {
        return Response.json({ model: body.model, created_at: new Date().toISOString(), response: "", done: true, done_reason: "load" });
    }
    const format = formatMessage(body.format);
    const images = imageParts(body.images);
    const user: ModelMessage = {
        role: "user",
        content: images.length > 0 ? [{ type: "text", text: body.prompt }, ...images] : body.prompt
    };
    const messages: ModelMessage[] = body.suffix
        ? completionMessages(body.prompt, body.suffix)
        : [...(body.system ? [{ role: "system" as const, content: body.system }] : []), user];
    const call: CompatCall = {
        caller,
        model: ollamaModelId(body.model),
        reasoning: ollamaReasoning(body.think),
        messages: format ? [format, ...messages] : messages,
        ...ollamaOptions(body.options),
        signal: request.signal,
        headers: request.headers
    };
    return answer(call, "generate", body.stream !== false, body.think !== false && body.think !== undefined, body.model);
});

export const embed = ollamaRoute(async (request, caller) => {
    const body = await readJsonBody(request, ollamaEmbedSchema, caller);
    if (isCompatError(body)) return ollamaErrorResponse(body);
    const values = embeddingInputs(body.input);
    if (isCompatError(values)) return ollamaErrorResponse(values);
    const started = Date.now();
    const result = await runEmbeddings(caller, embeddingModelFor(caller, ollamaModelId(body.model)), values, body.dimensions, request.signal);
    if (isCompatError(result)) return ollamaErrorResponse(result);
    return Response.json({
        model: body.model,
        embeddings: result.embeddings,
        total_duration: (Date.now() - started) * 1_000_000,
        load_duration: 0,
        prompt_eval_count: result.tokens
    });
});

export const embeddings = ollamaRoute(async (request, caller) => {
    const body = await readJsonBody(request, ollamaEmbeddingsSchema, caller);
    if (isCompatError(body)) return ollamaErrorResponse(body);
    const values = embeddingInputs(body.prompt);
    if (isCompatError(values)) return ollamaErrorResponse(values);
    const result = await runEmbeddings(caller, embeddingModelFor(caller, ollamaModelId(body.model)), values, undefined, request.signal);
    if (isCompatError(result)) return ollamaErrorResponse(result);
    return Response.json({ embedding: result.embeddings[0] ?? [] });
});

/** `GET /api/ollama`: Ollama's own liveness answer, behind the same gate. */
export const root = ollamaRoute(async () => new Response("Ollama is running", { headers: { "content-type": "text/plain" } }));
