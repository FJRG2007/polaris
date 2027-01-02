/**
 * The chat clients of the enterprise accounts that serve several vendors'
 * models behind one login, where the model decides which API it is asked by:
 *
 *   - Databricks: Claude on the Messages API, the models that only answer the
 *     Responses API there, everything else on the OpenAI chat API.
 *   - Neon AI Gateway: OpenAI's models on Responses, the rest on chat.
 *   - Cloudflare AI Gateway: the account's REST API, named to the gateway
 *     (developers.cloudflare.com/ai-gateway/usage/rest-api).
 *   - IBM watsonx.ai: the OpenAI-shaped chat endpoint, with the project in the
 *     body and an IAM token as the bearer (cloud.ibm.com/apidocs/watsonx-ai).
 *   - Infomaniak: an OpenAI-compatible endpoint per AI product.
 *   - SAP AI Core: the orchestration service (`cloud-sap.ts`).
 *   - Vertex AI's partner models: Claude and Mistral by `rawPredict`, the
 *     open models on the project's OpenAI-compatible endpoint.
 *
 * Server-only.
 */

import { createOpenAI } from "@ai-sdk/openai";
import { createMistral } from "@ai-sdk/mistral";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { defaultSettingsMiddleware, wrapLanguageModel, type LanguageModel } from "ai";
import {
    CLOUDFLARE_GATEWAY_HEADER,
    cloudflareGatewayBase,
    infomaniakBase,
    vertexHost,
    watsonxBase,
    type CloudCredential
} from "@/lib/agents/cloud-credentials";
import { providerRequestFetch } from "@/lib/polar/quality/provider-request";
import { databricksToken, googleServiceToken, watsonxToken } from "@/lib/agents/cloud-tokens";

type Of<P extends CloudCredential["provider"]> = Extract<CloudCredential, { provider: P }>;
export type Databricks = Of<"databricks">;
export type Neon = Of<"neon">;
export type CloudflareGateway = Of<"cloudflare-ai-gateway">;
export type Watsonx = Of<"watsonx">;
export type Infomaniak = Of<"infomaniak">;
export type Vertex = Of<"google-vertex">;

/** The API one model is asked by. */
export type GatewayWire = "chat" | "responses" | "anthropic";

/** OpenAI's models that answer the Responses API alone. */
const RESPONSES_ONLY = /(^|[./-])gpt-[\d.-]+-?(pro|codex)\b|codex/;

/** Which API a model of these three accounts is asked by. Pure. */
export function gatewayWire(provider: "databricks" | "neon" | "cloudflare-ai-gateway", model: string): GatewayWire {
    const id = model.toLowerCase();
    if (provider === "cloudflare-ai-gateway") {
        if (id.startsWith("anthropic/")) return "anthropic";
        return id.startsWith("openai/") ? "responses" : "chat";
    }
    if (provider === "neon") return /^gpt-\d/.test(id) ? "responses" : "chat";
    if (id.includes("claude")) return "anthropic";
    return RESPONSES_ONLY.test(id) ? "responses" : "chat";
}

/** Where a Databricks model answers: the workspace's AI gateway for the chat
 *  API and Unity Catalog's `system.ai` models, its serving endpoints for the
 *  rest. Pure. */
export function databricksBase(host: string, model: string): string {
    const wire = gatewayWire("databricks", model);
    if (wire === "chat") return `https://${host}/ai-gateway/mlflow/v1`;
    if (wire === "responses") return `https://${host}/serving-endpoints`;
    return model.startsWith("system.ai.")
        ? `https://${host}/ai-gateway/anthropic/v1`
        : `https://${host}/serving-endpoints/anthropic/v1`;
}

/** A fetch that carries a bearer asked for at each call, in place of whatever
 *  key the client was made with. */
export function bearerFetch(token: () => Promise<string>, request: typeof fetch = fetch): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.delete("x-api-key");
        headers.delete("x-goog-api-key");
        headers.set("authorization", `Bearer ${await token()}`);
        return request(input, { ...init, headers });
    }) as typeof fetch;
}

/** A Responses model that keeps nothing at the gateway: each turn carries its
 *  own history, since a stored item is only found where it was stored. */
export function statelessResponses(model: ReturnType<ReturnType<typeof createOpenAI>["responses"]>): LanguageModel {
    return wrapLanguageModel({
        model,
        middleware: defaultSettingsMiddleware({ settings: { providerOptions: { openai: { store: false } } } })
    });
}

/** One model on an account, by the API it is asked by. */
function wired(
    wire: GatewayWire,
    options: { name: string; baseURL: string; model: string; fetch: typeof fetch; headers?: Record<string, string> }
): LanguageModel {
    const { name, baseURL, model, fetch: request, headers } = options;
    // The key is a placeholder: `bearerFetch` sets the real one.
    if (wire === "anthropic") return createAnthropic({ apiKey: name, baseURL, headers, fetch: request })(model);
    if (wire === "responses")
        return statelessResponses(createOpenAI({ apiKey: name, baseURL, headers, fetch: request }).responses(model));
    const shaped = providerRequestFetch(name, request);
    return createOpenAICompatible({ name, baseURL, headers, includeUsage: true, fetch: shaped })(model);
}

export function databricksModel(credential: Databricks, model: string, request?: typeof fetch): LanguageModel {
    return wired(gatewayWire("databricks", model), {
        name: "databricks",
        baseURL: databricksBase(credential.host, model),
        model,
        fetch: bearerFetch(() => databricksToken(credential), request)
    });
}

export function neonModel(credential: Neon, model: string, request?: typeof fetch): LanguageModel {
    const wire = gatewayWire("neon", model);
    return wired(wire, {
        name: "neon",
        baseURL: `${credential.gatewayHost}${wire === "responses" ? "/openai/v1" : "/v1"}`,
        model,
        fetch: bearerFetch(async () => credential.token, request)
    });
}

export function cloudflareGatewayModel(
    credential: CloudflareGateway,
    model: string,
    request?: typeof fetch
): LanguageModel {
    return wired(gatewayWire("cloudflare-ai-gateway", model), {
        name: "cloudflare-ai-gateway",
        baseURL: cloudflareGatewayBase(credential.accountId),
        model,
        headers: { [CLOUDFLARE_GATEWAY_HEADER]: credential.gatewayId },
        fetch: bearerFetch(async () => credential.token, request)
    });
}

/**
 * A chat body as watsonx.ai takes it: the project it is billed to, and a tool
 * choice that is a word (`auto`) in `tool_choice_option`, since its
 * `tool_choice` only takes one named tool. Pure.
 */
export function watsonxBody(projectId: string, body: Record<string, unknown>): Record<string, unknown> {
    const { tool_choice: choice, ...rest } = body;
    const chosen =
        choice === undefined ? {} : typeof choice === "string" ? { tool_choice_option: choice } : { tool_choice: choice };
    return { ...rest, ...chosen, project_id: projectId };
}

export function watsonxModel(credential: Watsonx, model: string, request?: typeof fetch): LanguageModel {
    return createOpenAICompatible({
        name: "watsonx",
        baseURL: watsonxBase(credential.ibmRegion),
        includeUsage: true,
        fetch: providerRequestFetch("watsonx", bearerFetch(() => watsonxToken(credential.apiKey), request)),
        transformRequestBody: (body) => watsonxBody(credential.projectId, body)
    })(model);
}

export function infomaniakModel(credential: Infomaniak, model: string, request?: typeof fetch): LanguageModel {
    return createOpenAICompatible({
        name: "infomaniak",
        baseURL: infomaniakBase(credential.productId),
        includeUsage: true,
        fetch: providerRequestFetch("infomaniak", bearerFetch(async () => credential.token, request))
    })(model);
}

// ---------------------------------------------------------------------------
// Vertex AI partner models
// ---------------------------------------------------------------------------

/** Whose models a Vertex id names, by the path they are reached on. `openapi`
 *  is the project's own OpenAI-compatible endpoint. Pure. */
export function vertexPublisher(model: string): "google" | "anthropic" | "mistralai" | "openapi" {
    if (model.includes("/")) return "openapi";
    if (model.startsWith("claude-")) return "anthropic";
    if (/^(mistral|codestral|ministral|magistral|devstral)/.test(model)) return "mistralai";
    return "google";
}

function vertexProject(credential: Vertex): string {
    return `https://${vertexHost(credential.location)}/v1/projects/${credential.project}/locations/${credential.location}`;
}

/** The API version Vertex reads from a Claude request's body
 *  (platform.claude.com/docs/en/build-with-claude/claude-on-vertex-ai). */
const VERTEX_ANTHROPIC_VERSION = "vertex-2023-10-16";

/**
 * The request a partner model takes on Vertex: the model in the address rather
 * than the body, a verb for streaming, and for Claude the API version in the
 * body. Pure.
 */
export function vertexPredict(
    credential: Vertex,
    publisher: "anthropic" | "mistralai",
    body: Record<string, unknown>
): { url: string; body: Record<string, unknown> } {
    const { model, ...rest } = body;
    const verb = rest.stream === true ? "streamRawPredict" : "rawPredict";
    return {
        url: `${vertexProject(credential)}/publishers/${publisher}/models/${String(model)}:${verb}`,
        body:
            publisher === "anthropic"
                ? { ...rest, anthropic_version: VERTEX_ANTHROPIC_VERSION }
                : // Mistral keeps its own id in the body too, without the version.
                  { ...rest, model: String(model).replace(/@.*$/, "") }
    };
}

function predictFetch(credential: Vertex, publisher: "anthropic" | "mistralai", request: typeof fetch = fetch): typeof fetch {
    return (async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body !== "string") throw new Error("polar: Vertex request body is not text");
        const next = vertexPredict(credential, publisher, JSON.parse(init.body) as Record<string, unknown>);
        const headers = new Headers(init.headers);
        headers.delete("anthropic-version");
        return request(next.url, { ...init, headers, body: JSON.stringify(next.body) });
    }) as typeof fetch;
}

/** A Vertex model that is not Google's own. */
export function vertexPartnerModel(
    credential: Vertex,
    publisher: "anthropic" | "mistralai" | "openapi",
    model: string,
    request?: typeof fetch
): LanguageModel {
    const token = () => googleServiceToken(credential.serviceAccount);
    if (publisher === "openapi")
        return createOpenAICompatible({
            name: "google-vertex",
            baseURL: `${vertexProject(credential)}/endpoints/openapi`,
            includeUsage: true,
            fetch: providerRequestFetch("google-vertex", bearerFetch(token, request))
        })(model);
    const send = bearerFetch(token, predictFetch(credential, publisher, request));
    const baseURL = vertexProject(credential);
    if (publisher === "anthropic") return createAnthropic({ apiKey: "vertex", baseURL, fetch: send })(model);
    return createMistral({ apiKey: "vertex", baseURL, fetch: send })(model);
}
