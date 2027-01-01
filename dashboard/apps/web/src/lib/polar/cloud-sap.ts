/**
 * SAP AI Core as a chat provider, through its orchestration service.
 *
 * Orchestration has one endpoint for every vendor's model and a shape of its
 * own around OpenAI's: the model and its parameters sit in a `prompt_templating`
 * module, the conversation in a template, and each answer - or each streamed
 * piece of one - in `final_result`. So the OpenAI-compatible client is used as
 * it is, and this fetch rewrites what goes out and unwraps what comes back.
 *
 * Request and response shapes: github.com/SAP/ai-sdk-js,
 * `packages/orchestration/src/client/api/schema`.
 *
 * Server-only.
 */

import { providerRequestFetch } from "@/lib/polar/quality/provider-request";
import { z } from "zod";
import type { LanguageModel } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { sapApiBase, type CloudCredential } from "@/lib/agents/cloud-credentials";
import { CloudTokenError, sapToken, type TokenFetch } from "@/lib/agents/cloud-tokens";

export type SapAiCore = Extract<CloudCredential, { provider: "sap-ai-core" }>;

type Json = Record<string, unknown>;

/** How long a found deployment is used before it is looked up again. */
const DEPLOYMENT_TTL_MS = 5 * 60_000;
const LOOKUP_TIMEOUT_MS = 15_000;
const MAX_HELD = 500;

const deploymentsSchema = z.object({
    resources: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) })).max(10_000)
});

const held = new Map<string, { id: string; until: number }>();

/** Forget every found deployment (tests). */
export function forgetSapDeployments(): void {
    held.clear();
}

/** No orchestration deployment is running in this resource group. */
export class SapDeploymentError extends Error {
    readonly statusCode = 404;
    constructor() {
        super("polar: no running orchestration deployment");
        this.name = "SapDeploymentError";
    }
}

function sapHeaders(credential: SapAiCore, token: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, "ai-resource-group": credential.resourceGroup };
}

/** The running orchestration deployment of a resource group. */
export async function sapDeployment(
    credential: SapAiCore,
    request: TokenFetch = (url, init) => fetch(url, init),
    now = Date.now()
): Promise<string> {
    const base = sapApiBase(credential.serviceKey);
    const key = `${base}\n${credential.serviceKey.clientid}\n${credential.resourceGroup}`;
    const known = held.get(key);
    if (known && known.until > now) return known.id;
    const token = await sapToken(credential.serviceKey, request, now);
    let response: Response;
    try {
        response = await request(`${base}/lm/deployments?scenarioId=orchestration&status=RUNNING`, {
            headers: { ...sapHeaders(credential, token), accept: "application/json" },
            signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
        });
    } catch {
        throw new CloudTokenError("unreachable");
    }
    if (response.status === 401 || response.status === 403) throw new CloudTokenError("refused");
    if (!response.ok) throw new CloudTokenError("unreachable");
    const parsed = deploymentsSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new CloudTokenError("unreachable");
    const id = parsed.data.resources[0]?.id;
    if (!id) throw new SapDeploymentError();
    if (held.size >= MAX_HELD) held.clear();
    held.set(key, { id, until: now + DEPLOYMENT_TTL_MS });
    return id;
}

/** Every template mark in a text, broken so it is sent as the text it is:
 *  orchestration fills `{{?name}}` in, and refuses one it has no value for. */
function literal(value: unknown): unknown {
    if (typeof value === "string") return value.replace(/\{\{(?=\s*\?)/g, "{\u200b{");
    if (Array.isArray(value)) return value.map(literal);
    if (value && typeof value === "object")
        return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, literal(inner)]));
    return value;
}

/** Thinking as orchestration takes it back: blocks, not a string. */
function sapMessage(message: unknown): unknown {
    const plain = literal(message) as Json;
    if (typeof plain.reasoning_content !== "string") return plain;
    const { reasoning_content: thought, ...rest } = plain;
    return thought ? { ...rest, reasoning_content: [{ content: thought }] } : rest;
}

/** An OpenAI chat body as an orchestration request. Pure. */
export function sapRequest(body: Json): Json {
    const { model, messages, tools, response_format: format, stream, stream_options: streamOptions, ...params } = body;
    const usage = stream ? { stream_options: streamOptions ?? { include_usage: true } } : {};
    return {
        config: {
            modules: {
                prompt_templating: {
                    prompt: {
                        template: (Array.isArray(messages) ? messages : []).map(sapMessage),
                        ...(tools ? { tools } : {}),
                        ...(format ? { response_format: format } : {})
                    },
                    model: { name: model, version: "latest", params: { ...params, ...usage } }
                }
            },
            ...(stream ? { stream: { enabled: true } } : {})
        }
    };
}

/** The words in a list of thinking blocks. */
function thoughtText(value: unknown): unknown {
    if (!Array.isArray(value)) return value;
    return value.map((block) => (typeof block?.content === "string" ? block.content : "")).join("");
}

/** The OpenAI answer, or piece of one, inside an orchestration one. An error
 *  stays as it is, for the client to read. Pure. */
export function sapAnswer(value: unknown): unknown {
    if (!value || typeof value !== "object" || !("final_result" in value)) return value;
    const result = value.final_result as { choices?: unknown } | null;
    if (!result || !Array.isArray(result.choices)) return result;
    const choices = result.choices.map((choice: Json) => {
        const next = { ...choice };
        for (const part of ["message", "delta"] as const) {
            const held = next[part] as Json | undefined;
            if (held && "reasoning_content" in held)
                next[part] = { ...held, reasoning_content: thoughtText(held.reasoning_content) };
        }
        return next;
    });
    return { ...result, choices };
}

/** One line of a streamed answer, unwrapped; null to drop it (a piece with
 *  nothing from the model yet). Pure. */
export function sapStreamLine(line: string): string | null {
    if (!line.startsWith("data:")) return line;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return line;
    let parsed: unknown;
    try {
        parsed = JSON.parse(data);
    } catch {
        return line;
    }
    const answer = sapAnswer(parsed);
    // The first piece only names the request: no result, and no error either.
    if (answer === parsed && !("error" in (parsed as Json))) return null;
    return answer ? `data: ${JSON.stringify(answer)}` : null;
}

function unwrapStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    let rest = "";
    const pass = (line: string, out: TransformStreamDefaultController<string>) => {
        const next = sapStreamLine(line.replace(/\r$/, ""));
        if (next !== null) out.enqueue(`${next}\n`);
    };
    return body
        .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
        .pipeThrough(
            new TransformStream<string, string>({
                transform(chunk, out) {
                    const lines = (rest + chunk).split("\n");
                    rest = lines.pop() ?? "";
                    for (const line of lines) pass(line, out);
                },
                flush(out) {
                    if (rest) pass(rest, out);
                }
            })
        )
        .pipeThrough(new TextEncoderStream() as unknown as ReadableWritablePair<Uint8Array, string>);
}

/** The fetch that turns an OpenAI chat call into an orchestration one. */
export function sapFetch(credential: SapAiCore, request: typeof fetch = fetch): typeof fetch {
    const plain: TokenFetch = (url, init) => request(url, init);
    return (async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body !== "string") throw new Error("polar: SAP request body is not text");
        const deployment = await sapDeployment(credential, plain);
        const headers = new Headers(init.headers);
        for (const [name, value] of Object.entries(
            sapHeaders(credential, await sapToken(credential.serviceKey, plain))
        ))
            headers.set(name, value);
        const response = await request(
            `${sapApiBase(credential.serviceKey)}/inference/deployments/${deployment}/v2/completion`,
            { ...init, headers, body: JSON.stringify(sapRequest(JSON.parse(init.body) as Json)) }
        );
        if (!response.ok) return response;
        const sent = new Headers(response.headers);
        sent.delete("content-length");
        sent.delete("content-encoding");
        const shape = { status: response.status, statusText: response.statusText, headers: sent };
        if (response.body && sent.get("content-type")?.includes("text/event-stream"))
            return new Response(unwrapStream(response.body), shape);
        return new Response(JSON.stringify(sapAnswer(await response.json())), shape);
    }) as typeof fetch;
}

export function sapModel(credential: SapAiCore, model: string, request?: typeof fetch): LanguageModel {
    return createOpenAICompatible({
        name: "sap-ai-core",
        baseURL: sapApiBase(credential.serviceKey),
        fetch: providerRequestFetch("sap-ai-core", sapFetch(credential, request))
    })(model);
}
