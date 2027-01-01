/**
 * Finding out what an AI endpoint speaks, from its address alone.
 *
 * Somebody adding a provider Polaris does not know types where it lives. This
 * asks that address the few questions that tell the common wire formats apart
 * and reports what answered, so the form that follows is filled in rather than
 * guessed at:
 *
 * 1. `GET {root}/api/tags` - only the Ollama API answers it, with `{ models }`.
 * 2. `GET {base}/models` - the OpenAI-compatible list, `{ object: "list",
 *    data }`. A list carrying `has_more` and `display_name` is the Anthropic
 *    one; a refusal whose body is `{ type: "error" }` is Anthropic's too, and
 *    is asked again with `x-api-key` and `anthropic-version` to be sure.
 * 3. `GET {origin}/v1beta/models` - the Gemini API's list, `{ models }`, or its
 *    `{ error: { status } }` refusal. The key goes in `x-goog-api-key`, never
 *    in the address, where it would end up in logs.
 * 4. When a refusal names OAuth Protected Resource Metadata in
 *    `WWW-Authenticate` (RFC 9728), or nothing else answered, the metadata and
 *    then the authorization server's (RFC 8414, OpenID discovery) are read the
 *    way an MCP client finds where to sign in.
 *
 * What is found is stored on one of the two wires the runtimes speak: a
 * Gemini endpoint through its OpenAI-compatible base (`/v1beta/openai`), an
 * Ollama one through `/v1`. The auth kind is reported as found.
 *
 * Bounded everywhere, because the address is somebody else's choice: at most
 * `PROBE_BUDGET` requests, each with its own timeout and byte ceiling, the
 * whole look under `TOTAL_MS`, and every request through the guarded fetch
 * with private addresses refused - a first syntactic gate here, and the
 * resolved-address check in `configuredRequest` on every hop. A key typed for
 * the look is sent only to the address typed, and never logged or kept.
 *
 * Server-only.
 */

import { z } from "zod";
import { isProviderHost, isPublicHttpsHost } from "@/lib/integrations/custom-provider-schema";
import { configuredRequest, readCapped, RefusedAddressError } from "@/lib/safe-fetch";
import {
    parseChallenge,
    resourceMetadataUrls,
    serverMetadataUrls
} from "@/lib/polar/connectors/oauth";

/** Most requests one look makes. */
export const PROBE_BUDGET = 8;
/** How long one request may take. */
export const PROBE_TIMEOUT_MS = 4000;
/** How long the whole look may take. */
export const TOTAL_MS = 15_000;
/** Most bytes read from a model list. */
export const LIST_MAX_BYTES = 4 * 1024 * 1024;
/** Most bytes read from anything else. */
const SMALL_MAX_BYTES = 64 * 1024;
/** Most model ids handed back. */
export const MODELS_RETURNED = 50;
/** The Anthropic API version header every call to it carries. */
const ANTHROPIC_VERSION = "2023-06-01";

export type DiscoveredFormat = "openai" | "anthropic" | "gemini" | "ollama";
export type DiscoveredAuth = "none" | "bearer" | "x-api-key" | "query-key" | "oauth" | "unknown";

export interface DiscoveredOAuth {
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    scopes: string[];
}

export type Discovery =
    | {
          state: "found";
          format: DiscoveredFormat;
          /** The wire Polaris stores it on. */
          wire: "openai" | "anthropic";
          /** Where its calls are sent, on that wire. */
          baseUrl: string;
          /** The list a key can be checked against, when it refuses without one. */
          modelsUrl: string | null;
          auth: DiscoveredAuth;
          oauth: DiscoveredOAuth | null;
          /** A key was typed and the endpoint accepted it. */
          keyAccepted: boolean;
          /** A key was typed and the endpoint refused it. */
          keyRefused: boolean;
          modelCount: number;
          models: string[];
          probes: number;
      }
    | {
          state: "unknown";
          /** Something answered with a sign-in to follow, even if no format did. */
          auth: DiscoveredAuth;
          oauth: DiscoveredOAuth | null;
          probes: number;
      }
    | { state: "refused" }
    | { state: "unreachable"; probes: number };

/** One request as the look makes it: the guarded fetch, or a test's fake. */
export type ProbeRequest = (
    url: string,
    init: { headers: Record<string, string>; signal: AbortSignal }
) => Promise<Response>;

/** The look's own request. The local network is reached only at the address
 *  typed, never because an answer pointed there. */
const guardedRequest = (allowPrivate: boolean): ProbeRequest => (url, init) =>
    configuredRequest(
        url,
        { method: "GET", headers: init.headers, signal: init.signal, timeoutMs: PROBE_TIMEOUT_MS },
        { allowPrivate }
    );

interface Answer {
    status: number;
    challenge: string | null;
    body: unknown;
}

const openaiList = z.object({ data: z.array(z.unknown()).max(20_000) });
const ollamaList = z.object({
    models: z.array(z.object({ name: z.string().max(300) }).passthrough()).max(20_000)
});
const geminiList = z.object({
    models: z.array(z.object({ name: z.string().max(300) }).passthrough()).max(20_000)
});
const anthropicError = z.object({
    type: z.literal("error"),
    error: z.object({ type: z.string() })
});
const googleError = z.object({
    error: z.object({ status: z.string().min(1), code: z.number().optional() })
});
const resourceMetadata = z.object({
    resource: z.string().url().optional(),
    authorization_servers: z.array(z.string().url()).min(1),
    scopes_supported: z.array(z.string().max(200)).max(100).optional()
});
const serverMetadata = z.object({
    issuer: z.string().max(500).optional(),
    authorization_endpoint: z.string().url().max(500),
    token_endpoint: z.string().url().max(500),
    scopes_supported: z.array(z.string().max(200)).max(100).optional()
});

/** The ids in an OpenAI- or Anthropic-shaped list, each once. Pure. */
export function listedIds(payload: unknown): string[] {
    const parsed = openaiList.safeParse(payload);
    if (!parsed.success) return [];
    const ids = parsed.data.data
        .map((entry) =>
            entry && typeof entry === "object" ? (entry as { id?: unknown }).id : null
        )
        .filter((id): id is string => typeof id === "string" && /^[^\s/][^\s]{0,199}$/.test(id));
    return [...new Set(ids)];
}

/** Whether a model list is the Anthropic API's rather than an OpenAI one. Pure. */
export function isAnthropicList(payload: unknown): boolean {
    if (!payload || typeof payload !== "object") return false;
    const list = payload as { has_more?: unknown; data?: unknown };
    if (typeof list.has_more !== "boolean" || !Array.isArray(list.data)) return false;
    return list.data.every(
        (entry) => entry && typeof entry === "object" && "display_name" in entry
    );
}

/** The bases a typed address may mean: itself when it already names a version
 *  (`/v1`, `/api/v3`, `/openai`), else `/v1` under it first and then itself. Pure. */
export function candidateBases(url: string): string[] {
    const path = new URL(url).pathname;
    if (/\/(v\d+[a-z0-9]*|openai|anthropic|compatible-mode)$/i.test(path)) return [url];
    return [`${url}/v1`, url];
}

/** The address with a trailing version or compatibility segment taken off:
 *  where `/api/tags` and `/v1beta/models` live. Pure. */
export function rootOf(url: string): string {
    return url.replace(/\/(v\d+[a-z0-9]*|openai|anthropic)$/i, "");
}

/**
 * Look at an endpoint. `baseUrl` must already be normalized and checked
 * (`providerDiscoverySchema`); `key` is optional and only sent to it.
 */
export async function discoverProvider(
    baseUrl: string,
    key?: string,
    request: ProbeRequest | null = null,
    limits: { probeMs: number; totalMs: number } = { probeMs: PROBE_TIMEOUT_MS, totalMs: TOTAL_MS }
): Promise<Discovery> {
    if (!isProviderHost(baseUrl)) return { state: "refused" };
    const origin = new URL(baseUrl).origin;
    const own = (url: string) => URL.canParse(url) && new URL(url).origin === origin;
    const signal = AbortSignal.timeout(limits.totalMs);
    let probes = 0;
    let reached = false;
    let refusedAddress = false;
    let challengeMetadata: string | null = null;
    let challenged = false;

    const ask = async (
        url: string,
        headers: Record<string, string>,
        maxBytes = SMALL_MAX_BYTES
    ): Promise<Answer | null> => {
        if (probes >= PROBE_BUDGET || signal.aborted) return null;
        if (!own(url) && !isPublicHttpsHost(url)) return null;
        probes += 1;
        try {
            const response = await (request ?? guardedRequest(own(url)))(url, {
                headers: { accept: "application/json", ...headers },
                signal: AbortSignal.any([signal, AbortSignal.timeout(limits.probeMs)])
            });
            reached = true;
            const challenge = response.headers.get("www-authenticate");
            if (response.status === 401 && challenge) {
                challenged = true;
                challengeMetadata ??= parseChallenge(challenge).resourceMetadata;
            }
            let body: unknown = null;
            const bytes = response.body
                ? await readCapped(
                      response as unknown as Parameters<typeof readCapped>[0],
                      maxBytes
                  ).catch(() => null)
                : null;
            if (bytes) {
                try {
                    body = JSON.parse(new TextDecoder().decode(bytes));
                } catch {
                    body = null;
                }
            }
            return { status: response.status, challenge, body };
        } catch (error) {
            if (error instanceof RefusedAddressError) refusedAddress = true;
            return null;
        }
    };

    const typed = key?.trim() || "";
    const bearer: Record<string, string> = typed ? { authorization: `Bearer ${typed}` } : {};
    const anthropicHeaders: Record<string, string> = {
        "anthropic-version": ANTHROPIC_VERSION,
        ...(typed ? { "x-api-key": typed } : {})
    };
    const refused = (answer: Answer) => answer.status === 401 || answer.status === 403;
    const found = (
        format: DiscoveredFormat,
        wire: "openai" | "anthropic",
        base: string,
        answer: Answer,
        ids: string[],
        scheme: DiscoveredAuth,
        modelsUrl: string
    ): Discovery => {
        const ok = answer.status >= 200 && answer.status < 300;
        return {
            state: "found",
            format,
            wire,
            baseUrl: base,
            // A key can only be checked against a list that refuses without one.
            modelsUrl: refused(answer) || (ok && typed) ? modelsUrl : null,
            auth: ok && !typed ? "none" : challengeMetadata ? "oauth" : scheme,
            oauth: null,
            keyAccepted: ok && Boolean(typed),
            keyRefused: refused(answer) && Boolean(typed),
            modelCount: ids.length,
            models: ids.slice(0, MODELS_RETURNED),
            probes
        };
    };

    const root = rootOf(baseUrl);
    let result: Discovery | null = null;

    // 1. Ollama: only it answers /api/tags.
    if (!/\/(v\d+beta|openai|anthropic)$/i.test(baseUrl)) {
        const tags = await ask(`${root}/api/tags`, bearer, LIST_MAX_BYTES);
        const list = tags && tags.status === 200 ? ollamaList.safeParse(tags.body) : null;
        if (tags && list?.success) {
            const ids = [...new Set(list.data.models.map((model) => model.name))];
            result = found(
                "ollama",
                "openai",
                `${root}/v1`,
                tags,
                ids,
                "bearer",
                `${root}/v1/models`
            );
        }
    }

    // 2. The OpenAI-compatible list, which also tells an Anthropic one.
    if (!result) {
        for (const base of candidateBases(baseUrl)) {
            const models = `${base}/models`;
            const answer = await ask(models, bearer, LIST_MAX_BYTES);
            if (!answer) continue;
            if (answer.status === 200 && isAnthropicList(answer.body)) {
                result = found(
                    "anthropic",
                    "anthropic",
                    base,
                    answer,
                    listedIds(answer.body),
                    "x-api-key",
                    models
                );
                break;
            }
            if (answer.status === 200 && openaiList.safeParse(answer.body).success) {
                result = found(
                    "openai",
                    "openai",
                    base,
                    answer,
                    listedIds(answer.body),
                    "bearer",
                    models
                );
                break;
            }
            if (refused(answer) && anthropicError.safeParse(answer.body).success) {
                // Asked again the way the Anthropic API is asked, to list its models.
                const again = await ask(models, anthropicHeaders, LIST_MAX_BYTES);
                const answered = again && (again.status === 200 || refused(again)) ? again : answer;
                result = found(
                    "anthropic",
                    "anthropic",
                    base,
                    answered,
                    listedIds(answered.body),
                    "x-api-key",
                    models
                );
                break;
            }
            if (refused(answer) && !googleError.safeParse(answer.body).success) {
                result = found("openai", "openai", base, answer, [], "bearer", models);
                break;
            }
        }
    }

    // 3. The Gemini API's own list.
    if (!result) {
        const answer = await ask(
            `${origin}/v1beta/models`,
            typed ? { "x-goog-api-key": typed } : {},
            LIST_MAX_BYTES
        );
        const list = answer && answer.status === 200 ? geminiList.safeParse(answer.body) : null;
        if (
            answer &&
            (list?.success || (answer.status >= 400 && googleError.safeParse(answer.body).success))
        ) {
            const ids = list?.success
                ? [...new Set(list.data.models.map((model) => model.name.replace(/^models\//, "")))]
                : [];
            result = found(
                "gemini",
                "openai",
                `${origin}/v1beta/openai`,
                answer,
                ids,
                "query-key",
                `${origin}/v1beta/openai/models`
            );
        }
    }

    // 4. OAuth, when a refusal named its metadata or nothing else answered.
    const oauth =
        result && !challengeMetadata ? null : await discoverOAuth(baseUrl, challengeMetadata, ask);
    if (result?.state === "found") {
        return { ...result, auth: oauth ? "oauth" : result.auth, oauth, probes };
    }
    if (refusedAddress && !reached) return { state: "refused" };
    if (!reached) return { state: "unreachable", probes };
    return {
        state: "unknown",
        auth: oauth ? "oauth" : challenged ? "bearer" : "unknown",
        oauth,
        probes
    };
}

/** Where an endpoint says to sign in: RFC 9728 metadata, then RFC 8414. */
async function discoverOAuth(
    server: string,
    named: string | null,
    ask: (url: string, headers: Record<string, string>) => Promise<Answer | null>
): Promise<DiscoveredOAuth | null> {
    let resource: z.infer<typeof resourceMetadata> | null = null;
    for (const candidate of named ? [named] : resourceMetadataUrls(server)) {
        const answer = await ask(candidate, {});
        const parsed = answer?.status === 200 ? resourceMetadata.safeParse(answer.body) : null;
        if (parsed?.success) {
            resource = parsed.data;
            break;
        }
    }
    const issuer = resource?.authorization_servers[0];
    if (!issuer || !isPublicHttpsHost(issuer)) return null;
    for (const candidate of serverMetadataUrls(issuer)) {
        const answer = await ask(candidate, {});
        const parsed = answer?.status === 200 ? serverMetadata.safeParse(answer.body) : null;
        if (!parsed?.success) continue;
        if (
            !isPublicHttpsHost(parsed.data.authorization_endpoint) ||
            !isPublicHttpsHost(parsed.data.token_endpoint)
        )
            return null;
        return {
            issuer: parsed.data.issuer ?? issuer,
            authorizationEndpoint: parsed.data.authorization_endpoint,
            tokenEndpoint: parsed.data.token_endpoint,
            scopes: (resource?.scopes_supported ?? parsed.data.scopes_supported ?? []).slice(0, 20)
        };
    }
    return null;
}
