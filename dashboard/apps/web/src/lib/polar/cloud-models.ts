/**
 * The chat clients for cloud accounts (`agents/cloud-credentials.ts`), and the
 * checks a new one is put through before it is stored.
 *
 *   - Amazon Bedrock: the Converse API (`@ai-sdk/amazon-bedrock`), with a
 *     Bedrock API key as a bearer or every request SigV4-signed here by
 *     `integrations/aws-sign.ts` from the access key.
 *   - Azure OpenAI / AI Foundry: the resource's v1 API, OpenAI's own shape,
 *     with an `api-key` header or an Entra token; the model is a deployment.
 *     Claude deployments answer the Messages API on the same resource.
 *   - Google Vertex AI: Gemini on the `publishers/google` path, the same API
 *     Google AI speaks, with a service account's token as a bearer; the
 *     partners' models by `cloud-gateways.ts`.
 *   - Snowflake Cortex and DigitalOcean: OpenAI-compatible endpoints, bearer.
 *   - Databricks, watsonx.ai, Cloudflare AI Gateway, Neon and Infomaniak
 *     (`cloud-gateways.ts`), and SAP AI Core (`cloud-sap.ts`).
 *
 * Server-only.
 */

import { z } from "zod";
import { wrapLanguageModel, type LanguageModel } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogle } from "@ai-sdk/google";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { bedrockStreamFallback } from "@/lib/polar/bedrock-stream";
import { awsEncode, signAwsRequest } from "@/lib/integrations/aws-sign";
import * as gateways from "@/lib/polar/cloud-gateways";
import { providerRequestFetch } from "@/lib/polar/quality/provider-request";
import { SapDeploymentError, sapDeployment, sapModel } from "@/lib/polar/cloud-sap";
import {
    CloudTokenError,
    databricksToken,
    entraToken,
    googleServiceToken,
    watsonxToken,
    type TokenFetch
} from "@/lib/agents/cloud-tokens";
import {
    DIGITALOCEAN_BASE,
    bedrockRuntimeHost,
    foundryAnthropicBase,
    infomaniakBase,
    readCloudSecret,
    snowflakeBase,
    vertexHost,
    type CloudCredential
} from "@/lib/agents/cloud-credentials";

type Bedrock = Extract<CloudCredential, { provider: "amazon-bedrock" }>;
type Azure = Extract<CloudCredential, { provider: "azure" }>;
type Vertex = Extract<CloudCredential, { provider: "google-vertex" }>;

/** Every model id a request path carries, as SigV4 signs it outside S3: each
 *  segment encoded once more than it is sent (`%3A` -> `%253A`). */
export function bedrockCanonicalPath(pathname: string): string {
    return pathname
        .split("/")
        .map((segment) => awsEncode(segment))
        .join("/");
}

function bodyText(body: RequestInit["body"]): string {
    if (body === undefined || body === null) return "";
    if (typeof body === "string") return body;
    if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8");
    throw new Error("polar: Bedrock request body is not text");
}

/** A fetch that signs each Bedrock request with the account's access key, in
 *  place of the bearer the client was configured with. */
export function bedrockSigningFetch(
    credential: Extract<Bedrock, { method: "keys" }>,
    request: TokenFetch = (url, init) => fetch(url, init),
    clock: () => Date = () => new Date()
): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const body = bodyText(init?.body);
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        const signed = signAwsRequest({
            credentials: {
                accessKeyId: credential.accessKeyId,
                secretAccessKey: credential.secretAccessKey,
                region: credential.region,
                ...(credential.sessionToken ? { sessionToken: credential.sessionToken } : {})
            },
            service: "bedrock",
            host: url.host,
            method: init?.method ?? "GET",
            path: url.pathname,
            canonicalPath: bedrockCanonicalPath(url.pathname),
            query: url.search.replace(/^\?/, ""),
            body,
            contentType: headers.get("content-type") ?? "application/json",
            now: clock()
        });
        for (const [name, value] of Object.entries(signed.headers)) {
            if (name !== "host") headers.set(name, value);
        }
        return request(url.href, { ...init, headers, body: body || undefined });
    }) as typeof fetch;
}

function bedrockClient(credential: Bedrock, model: string) {
    if (credential.method === "api-key") {
        return createAmazonBedrock({ region: credential.region, apiKey: credential.apiKey })(model);
    }
    // The bearer is a placeholder the signing fetch replaces, so the client's
    // own signer never runs.
    return createAmazonBedrock({
        region: credential.region,
        apiKey: "sigv4",
        baseURL: `https://${bedrockRuntimeHost(credential.region)}`,
        fetch: bedrockSigningFetch(credential)
    })(model);
}

/** A stream the account or the model refuses is asked again whole
 *  (`bedrock-stream.ts`). */
function bedrockModel(credential: Bedrock, model: string): LanguageModel {
    return wrapLanguageModel({ model: bedrockClient(credential, model), middleware: bedrockStreamFallback() });
}

/** The header an Azure request authenticates with: the resource key, or an
 *  Entra token for the Cognitive Services scope. */
async function azureAuth(credential: Azure, request?: TokenFetch): Promise<[string, string]> {
    if (credential.method === "key") return ["api-key", credential.apiKey];
    return ["authorization", `Bearer ${await entraToken(credential, request)}`];
}

function azureFetch(credential: Azure): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        headers.delete("x-api-key");
        const [name, value] = await azureAuth(credential);
        headers.set(name, value);
        return fetch(input, { ...init, headers });
    }) as typeof fetch;
}

function azureModel(credential: Azure, deployment: string): LanguageModel {
    // A deployment is named by whoever made it; the portal names it after the model.
    if (/claude/i.test(deployment))
        return createAnthropic({
            baseURL: foundryAnthropicBase(credential.endpoint),
            apiKey: "azure",
            fetch: azureFetch(credential)
        })(deployment);
    return createOpenAI({
        name: "azure",
        baseURL: `${credential.endpoint}/openai/v1`,
        apiKey: "azure",
        // A deployment is named freely, so a reasoning model is only known by
        // the refusal that asks for `max_completion_tokens`.
        fetch: providerRequestFetch("azure", azureFetch(credential))
    }).chat(deployment);
}

export function vertexBase(credential: Vertex): string {
    return `https://${vertexHost(credential.location)}/v1beta1/projects/${credential.project}/locations/${credential.location}/publishers/google`;
}

function vertexModel(credential: Vertex, model: string): LanguageModel {
    const publisher = gateways.vertexPublisher(model);
    if (publisher !== "google") return gateways.vertexPartnerModel(credential, publisher, model);
    const fetchWithToken = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.delete("x-goog-api-key");
        headers.set("authorization", `Bearer ${await googleServiceToken(credential.serviceAccount)}`);
        return fetch(input, { ...init, headers });
    }) as typeof fetch;
    return createGoogle({ apiKey: "vertex", baseURL: vertexBase(credential), fetch: fetchWithToken })(model);
}

/**
 * Cortex's Chat Completions refuses `max_tokens` ("Error (deprecated)" in its
 * compatibility table, docs.snowflake.com/en/user-guide/snowflake-cortex/open_ai_sdk)
 * and takes `max_completion_tokens`, as OpenCode's plugin sets. Pure.
 */
export function snowflakeBody(body: Record<string, unknown>): Record<string, unknown> {
    if (!("max_tokens" in body)) return body;
    const { max_tokens: most, ...rest } = body;
    return most === undefined ? rest : { ...rest, max_completion_tokens: most };
}

/**
 * A stored cloud key that cannot be read (saved as a bare string, or without
 * its region). Carries a 401 so the failure reads as "the key" and the chat
 * offers the edit-key action, never the generic sentence.
 */
export class CloudCredentialError extends Error {
    readonly statusCode = 401;
    constructor() {
        super("polar: unreadable cloud credential");
        this.name = "CloudCredentialError";
    }
}

/** The AI SDK model for a stored cloud credential's secret. */
export function cloudLanguageModel(secret: string, model: string): LanguageModel {
    const credential = readCloudSecret(secret);
    if (!credential) throw new CloudCredentialError();
    switch (credential.provider) {
        case "amazon-bedrock":
            return bedrockModel(credential, model);
        case "azure":
            return azureModel(credential, model);
        case "google-vertex":
            return vertexModel(credential, model);
        case "snowflake-cortex":
            return createOpenAICompatible({
                name: "snowflake-cortex",
                baseURL: snowflakeBase(credential.account),
                apiKey: credential.token,
                includeUsage: true,
                fetch: providerRequestFetch("snowflake-cortex"),
                transformRequestBody: snowflakeBody
            })(model);
        case "digitalocean":
            return createOpenAICompatible({
                name: "digitalocean",
                baseURL: DIGITALOCEAN_BASE,
                apiKey: credential.token,
                includeUsage: true,
                fetch: providerRequestFetch("digitalocean")
            })(model);
        case "databricks":
            return gateways.databricksModel(credential, model);
        case "watsonx":
            return gateways.watsonxModel(credential, model);
        case "cloudflare-ai-gateway":
            return gateways.cloudflareGatewayModel(credential, model);
        case "sap-ai-core":
            return sapModel(credential, model);
        case "neon":
            return gateways.neonModel(credential, model);
        case "infomaniak":
            return gateways.infomaniakModel(credential, model);
    }
}

/**
 * Whether a catalog model can be asked through this cloud account's client.
 * Vertex's own list also holds speech and embedding models, which are left out;
 * Azure lists its deployments instead of the catalog. Pure.
 */
export function cloudListsModel(provider: string, model: string): boolean {
    if (provider === "google-vertex")
        return gateways.vertexPublisher(model) !== "google" || (/^(gemini|gemma)/.test(model) && !model.includes("@"));
    if (provider === "azure") return false;
    return true;
}

const deploymentsSchema = z.object({
    data: z.array(z.object({ id: z.string().min(1).max(128), model: z.string().max(200).optional() })).max(1000)
});

/** Models a deployment cannot be chatted with on. */
const NOT_CHAT = /embedding|whisper|tts|transcribe|dall-e|image|sora|realtime|audio/i;

/** The chat deployments in a resource's deployment list. Pure. */
export function chatDeployments(payload: unknown): string[] | null {
    const listed = deploymentsSchema.safeParse(payload);
    if (!listed.success) return null;
    return listed.data.data.filter((entry) => !NOT_CHAT.test(entry.model ?? entry.id)).map((entry) => entry.id);
}

/** What an Azure resource says it has deployed, read with the key or the Entra
 *  sign-in. The status says why there are no names. */
export async function listAzureDeployments(
    credential: Azure,
    request: TokenFetch = (url, init) => fetch(url, init)
): Promise<{ status: number | null; names: string[] | null }> {
    const [name, value] = await azureAuth(credential, request);
    const response = await asked(request, `${credential.endpoint}/openai/deployments?api-version=2022-12-01`, {
        [name]: value
    });
    if (!response) return { status: null, names: null };
    return {
        status: response.status,
        names: response.ok ? chatDeployments(await response.json().catch(() => null)) : null
    };
}

export type CloudCheck =
    | { ok: true; credential: CloudCredential }
    | { ok: false; reason: "refused" | "unreachable" | "no-deployments" | "no-orchestration" };

const CHECK_TIMEOUT_MS = 15_000;

async function asked(request: TokenFetch, url: string, headers: Record<string, string>): Promise<Response | null> {
    try {
        return await request(url, { headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    } catch {
        return null;
    }
}

/**
 * Put a new cloud credential to its vendor before it is stored, where a
 * request that cannot change anything exists: Entra and Google sign-ins are
 * exchanged for a token, Azure's deployments are listed (and kept, since they
 * are the models), SAP's orchestration deployment is looked up, and a
 * DigitalOcean, Infomaniak or Databricks token lists the models it may call.
 * The rest have no such request that a key without extra permissions may make,
 * so they are stored as typed.
 */
export async function checkCloudCredential(
    credential: CloudCredential,
    request: TokenFetch = (url, init) => fetch(url, init)
): Promise<CloudCheck> {
    try {
        if (credential.provider === "google-vertex") {
            await googleServiceToken(credential.serviceAccount, request);
            return { ok: true, credential };
        }
        if (credential.provider === "digitalocean") {
            const response = await asked(request, `${DIGITALOCEAN_BASE}/models`, {
                authorization: `Bearer ${credential.token}`
            });
            if (!response) return { ok: false, reason: "unreachable" };
            if (response.status === 401 || response.status === 403) return { ok: false, reason: "refused" };
            return { ok: true, credential };
        }
        if (credential.provider === "azure") {
            const listed = await listAzureDeployments(credential, request);
            if (listed.status === null) return { ok: false, reason: "unreachable" };
            if (listed.status === 401) return { ok: false, reason: "refused" };
            // An Entra application may be allowed to chat and not to list; the
            // deployments typed into the form are what it serves then.
            const deployments = [...new Set([...credential.deployments, ...(listed.names ?? [])])].slice(0, 100);
            if (deployments.length === 0) return { ok: false, reason: "no-deployments" };
            return { ok: true, credential: { ...credential, deployments } };
        }
        if (credential.provider === "watsonx") {
            await watsonxToken(credential.apiKey, request);
            return { ok: true, credential };
        }
        if (credential.provider === "sap-ai-core") {
            await sapDeployment(credential, request);
            return { ok: true, credential };
        }
        if (credential.provider === "databricks" || credential.provider === "infomaniak") {
            const token = credential.provider === "databricks" ? await databricksToken(credential, request) : credential.token;
            const url =
                credential.provider === "databricks"
                    ? `https://${credential.host}/api/2.0/serving-endpoints`
                    : `${infomaniakBase(credential.productId)}/models`;
            const response = await asked(request, url, { authorization: `Bearer ${token}` });
            if (!response) return { ok: false, reason: "unreachable" };
            // A 403 is a token that may ask models without being allowed to list them.
            if (response.status === 401) return { ok: false, reason: "refused" };
            return { ok: true, credential };
        }
        return { ok: true, credential };
    } catch (caught) {
        if (caught instanceof CloudTokenError) return { ok: false, reason: caught.reason };
        if (caught instanceof SapDeploymentError) return { ok: false, reason: "no-orchestration" };
        throw caught;
    }
}
