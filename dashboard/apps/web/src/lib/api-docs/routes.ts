/**
 * Every route that answers to an API key, described once.
 *
 * This list is the API reference and the usage screen's vocabulary at the same
 * time: the OpenAPI document is built from it, and a call a key made is filed
 * under the path template here that it matched. Request schemas are the ones
 * the routes themselves parse with, imported rather than restated, so the
 * reference cannot describe a field the route no longer reads. Responses are
 * written out here from what each route returns.
 *
 * A test reads every `file` and fails when it does not authenticate with a key,
 * and when a route under /api/v1 is missing from this list.
 */

import * as core from "@polaris/core";
import { z, type ZodTypeAny } from "zod";
import { clientConnectSchema } from "@/lib/vpn/wireguard";
import * as schemas from "@/lib/deploy/api/schemas";
import { nativeAlertSchema } from "@/lib/alerts/parse";
import * as sdk from "@polaris/sdk";
import * as lifecycle from "@/lib/agents/session-lifecycle-shared";
import * as gateway from "@/lib/polar/compat/gateway-schemas";
import { geminiRequestSchema } from "@/lib/polar/compat/gemini-request";
import * as ollama from "@/lib/polar/compat/ollama-wire";
import { appChangeSchema, appCreateSchema } from "@/lib/polar/gateway/app-api-schema";
import { environmentInputSchema } from "@/lib/agents/environments/schema";
import { checkEmailSchema } from "@/lib/mail-server/app-mail/check";
import * as store from "@/lib/deploy/app-store/schema";
import { sendEmailSchema } from "@/lib/mail-server/app-mail/compose";
import { receivedQuery } from "@/lib/mail-server/app-mail/received-schema";
import { MESSAGE_STATUSES, RECIPIENT_STATUSES } from "@/lib/mail-server/app-mail/records";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface DocumentedResponse {
    description: string;
    /** JSON body; absent for a response with no body. */
    schema?: ZodTypeAny;
    /** Also answers in text/plain (`?format=text`, or a streamed log). */
    text?: boolean;
}

export interface DocumentedRoute {
    method: HttpMethod;
    /** OpenAPI path template, `{name}` for a segment. */
    path: string;
    /** The route file, relative to src/app. */
    file: string;
    tag: "Account" | "Deploy" | "MCP" | "Polar" | "Alerts" | "Analytics" | "Email";
    /** Authenticated by an alert address's secret rather than an API key. */
    topicSecret?: true;
    /** Takes no key: what is sent proves who is calling. */
    ownIdentity?: true;
    summary: string;
    description?: string;
    /** Changes something, and counts against the stricter rate limit. */
    changes: boolean;
    params?: Record<string, ZodTypeAny>;
    query?: z.AnyZodObject;
    body?: ZodTypeAny;
    /** The body is raw bytes rather than JSON (an image archive). */
    binaryBody?: { contentType: string; headers: Record<string, string> };
    responses: Record<number, DocumentedResponse>;
}

const ok = (schema: ZodTypeAny, text = true): DocumentedResponse => ({
    description: "OK",
    schema,
    text
});
const accepted = (schema: ZodTypeAny): DocumentedResponse => ({
    description: "Accepted",
    schema,
    text: true
});

const alertAnswer = z.object({
    id: z.string(),
    time: z.number().int(),
    event: z.literal("message"),
    topic: z.string(),
    message: z.string(),
    priority: z.number().int(),
    recipients: z.number().int()
});

/** A compatible request: the wire format's own, read by the route itself. */
const compatBody = z.object({ model: z.string() }).passthrough();
const compatAnswer = (description: string) => z.record(z.unknown()).describe(description);

/** An entity whose fields this reference does not pin down. */
const entity = (description: string) => z.object({}).passthrough().describe(description);

const serviceId = {
    id: z.string().describe("A service id, or project/service, or project/environment/service")
};
const uuidParam = { id: schemas.idSchema };
const formatQuery = z.object({
    format: z
        .enum(["json", "text"])
        .optional()
        .describe("text answers in plain text instead of JSON")
});
const redeployQuery = formatQuery.merge(schemas.redeployQuerySchema);
const emailPerson = z.object({ address: z.string(), name: z.string() });

const receivedEmail = z.object({
    id: z.string().uuid(),
    address: z.string().describe("The project's address it arrived at"),
    from: emailPerson,
    subject: z.string(),
    size: z.number().int(),
    spam: z.boolean(),
    receivedAt: z.string()
});

const redeployed = z.boolean().describe("Whether the change is being redeployed");
const sessionParam = { id: z.string().uuid().describe("A session id") };
const execParam = { ...sessionParam, exec: z.string().describe("A command's id") };

const variableRoutes = (
    prefix: string,
    file: string,
    param: Record<string, ZodTypeAny>,
    /** Whose variables these are, "a service" or "an environment": keeps each summary unique. */
    owner: string
): DocumentedRoute[] => [
    {
        method: "GET",
        path: `${prefix}/variables`,
        file: `${file}/variables/route.ts`,
        tag: "Deploy",
        summary: `List ${owner}'s variables`,
        description: "Secret values are withheld.",
        changes: false,
        params: param,
        query: formatQuery,
        responses: {
            200: ok(
                z.object({
                    variables: z.array(
                        z
                            .object({
                                id: z.string(),
                                key: z.string(),
                                isSecret: z.boolean(),
                                value: z.string().nullable()
                            })
                            .passthrough()
                    )
                })
            )
        }
    },
    {
        method: "POST",
        path: `${prefix}/variables`,
        file: `${file}/variables/route.ts`,
        tag: "Deploy",
        summary: `Set a variable on ${owner}`,
        changes: true,
        params: param,
        query: formatQuery,
        body: schemas.setVariableSchema,
        responses: { 200: ok(z.object({ saved: z.string(), redeployed })) }
    },
    {
        method: "POST",
        path: `${prefix}/variables/import`,
        file: `${file}/variables/import/route.ts`,
        tag: "Deploy",
        summary: `Import a .env file into ${owner}`,
        changes: true,
        params: param,
        query: formatQuery,
        body: schemas.importVariablesSchema,
        responses: { 200: ok(z.object({ count: z.number().int(), redeployed })) }
    }
];

/** Polar's gateway (`lib/polar/compat`, `lib/polar/gateway`): the OpenAI
 *  routes beside the chat ones, the same routes again behind a URL token, the
 *  Gemini wire and the Ollama emulation. */
const tokenParam = { token: z.string().describe("A Polar URL token, made in Polar settings > API") };
const geminiModelParam = {
    model: z.string().describe("A model id, `~` for `/`; for POST, followed by :generateContent, :streamGenerateContent or :countTokens")
};
const usageReport = z
    .object({
        month: z.string(),
        resetsAt: z.string(),
        requests: z.number().int(),
        tokens: z.object({ input: z.number().int(), output: z.number().int(), total: z.number().int() }),
        byProvider: z.array(z.record(z.unknown())),
        byKey: z.array(z.record(z.unknown()))
    })
    .passthrough();

interface GatewayRoute {
    method: HttpMethod;
    /** Under /api/v1. */
    path: string;
    summary: string;
    changes: boolean;
    body?: ZodTypeAny;
    answer: ZodTypeAny;
}

const OPENAI_GATEWAY: readonly GatewayRoute[] = [
    { method: "POST", path: "embeddings", summary: "Embeddings, from one embedding family", changes: true, body: gateway.embeddingRequestSchema, answer: compatAnswer("A list of embeddings") },
    { method: "POST", path: "images/generations", summary: "Generate images on Polar's keys", changes: true, body: gateway.imageRequestSchema, answer: compatAnswer("The pictures, as base64 or data URLs") },
    { method: "POST", path: "audio/speech", summary: "Text to speech on Polar's keys", changes: true, body: gateway.speechRequestSchema, answer: compatAnswer("The audio") },
    { method: "POST", path: "audio/transcriptions", summary: "Transcribe an audio file on Polar's keys", changes: true, answer: compatAnswer("The text, in the format asked") },
    { method: "POST", path: "completions", summary: "Legacy text completions, answered by Polar", changes: true, body: gateway.completionRequestSchema, answer: compatAnswer("A text completion, or its event stream") },
    { method: "GET", path: "usage", summary: "This month's gateway usage", changes: false, answer: usageReport }
];

/** Every route a URL token reaches: the gateway's and the chat wires'. */
const TOKEN_GATEWAY: readonly GatewayRoute[] = [
    { method: "POST", path: "chat/completions", summary: "Chat Completions with a URL token", changes: true, body: compatBody, answer: compatAnswer("A chat completion, or its event stream") },
    { method: "POST", path: "messages", summary: "Anthropic Messages with a URL token", changes: true, body: compatBody, answer: compatAnswer("An Anthropic message, or its event stream") },
    { method: "POST", path: "messages/count_tokens", summary: "Count tokens with a URL token", changes: false, body: compatBody, answer: z.object({ input_tokens: z.number().int() }) },
    { method: "POST", path: "responses", summary: "Responses API with a URL token", changes: true, body: compatBody, answer: compatAnswer("A response, or its event stream") },
    { method: "GET", path: "models", summary: "The models a URL token can address", changes: false, answer: compatAnswer("The model list") },
    { method: "POST", path: "embeddings", summary: "Embeddings with a URL token", changes: true, body: gateway.embeddingRequestSchema, answer: compatAnswer("A list of embeddings") },
    { method: "POST", path: "images/generations", summary: "Generate images with a URL token", changes: true, body: gateway.imageRequestSchema, answer: compatAnswer("The pictures, as base64 or data URLs") },
    { method: "POST", path: "audio/speech", summary: "Text to speech with a URL token", changes: true, body: gateway.speechRequestSchema, answer: compatAnswer("The audio") },
    { method: "POST", path: "audio/transcriptions", summary: "Transcribe audio with a URL token", changes: true, answer: compatAnswer("The text, in the format asked") },
    { method: "POST", path: "completions", summary: "Text completions with a URL token", changes: true, body: gateway.completionRequestSchema, answer: compatAnswer("A text completion, or its event stream") },
    { method: "GET", path: "usage", summary: "This month's usage, with a URL token", changes: false, answer: usageReport }
];

const OLLAMA_ROUTES: readonly { method: HttpMethod; name: string; summary: string; body?: ZodTypeAny }[] = [
    { method: "GET", name: "tags", summary: "Ollama: the models" },
    { method: "POST", name: "chat", summary: "Ollama: chat", body: ollama.ollamaChatSchema },
    { method: "POST", name: "generate", summary: "Ollama: generate", body: ollama.ollamaGenerateSchema },
    { method: "POST", name: "show", summary: "Ollama: one model", body: ollama.ollamaShowSchema },
    { method: "GET", name: "version", summary: "Ollama: version" },
    { method: "POST", name: "embed", summary: "Ollama: embeddings", body: ollama.ollamaEmbedSchema },
    { method: "POST", name: "embeddings", summary: "Ollama: one embedding (legacy)", body: ollama.ollamaEmbeddingsSchema }
];

const GATEWAY_ROUTES: readonly DocumentedRoute[] = [
    ...OPENAI_GATEWAY.map(
        (route): DocumentedRoute => ({
            method: route.method,
            path: `/api/v1/${route.path}`,
            file: `api/v1/${route.path}/route.ts`,
            tag: "Polar",
            summary: route.summary,
            changes: route.changes,
            ...(route.body ? { body: route.body } : {}),
            responses: { 200: ok(route.answer, false) }
        })
    ),
    ...TOKEN_GATEWAY.map(
        (route): DocumentedRoute => ({
            method: route.method,
            path: `/api/v1/t/{token}/${route.path}`,
            file: `api/v1/t/[token]/${route.path}/route.ts`,
            tag: "Polar",
            summary: route.summary,
            changes: route.changes,
            params: tokenParam,
            ...(route.body ? { body: route.body } : {}),
            responses: { 200: ok(route.answer, false) }
        })
    ),
    {
        method: "GET",
        path: "/api/v1beta/models",
        file: "api/v1beta/models/route.ts",
        tag: "Polar",
        summary: "Gemini API: the models",
        changes: false,
        responses: { 200: ok(z.object({ models: z.array(z.record(z.unknown())) }).passthrough(), false) }
    },
    {
        method: "GET",
        path: "/api/v1beta/models/{model}",
        file: "api/v1beta/models/[model]/route.ts",
        tag: "Polar",
        summary: "Gemini API: one model",
        changes: false,
        params: geminiModelParam,
        responses: { 200: ok(z.record(z.unknown()), false) }
    },
    {
        method: "POST",
        path: "/api/v1beta/models/{model}",
        file: "api/v1beta/models/[model]/route.ts",
        tag: "Polar",
        summary: "Gemini API: generate or count tokens",
        changes: true,
        params: geminiModelParam,
        body: geminiRequestSchema,
        responses: { 200: ok(compatAnswer("A GenerateContentResponse, its stream, or a token count"), false) }
    },
    {
        method: "GET",
        path: "/api/ollama",
        file: "api/ollama/route.ts",
        tag: "Polar",
        summary: "Ollama: is it running",
        changes: false,
        responses: { 200: { description: "OK", text: true } }
    },
    {
        method: "GET",
        path: "/api/ollama/t/{token}",
        file: "api/ollama/t/[token]/route.ts",
        tag: "Polar",
        summary: "Ollama with a URL token: is it running",
        changes: false,
        params: tokenParam,
        responses: { 200: { description: "OK", text: true } }
    },
    ...OLLAMA_ROUTES.flatMap((route): DocumentedRoute[] => [
        {
            method: route.method,
            path: `/api/ollama/api/${route.name}`,
            file: `api/ollama/api/${route.name}/route.ts`,
            tag: "Polar",
            summary: route.summary,
            changes: route.method === "POST",
            ...(route.body ? { body: route.body } : {}),
            responses: { 200: ok(compatAnswer("Ollama's answer; NDJSON while streaming"), false) }
        },
        {
            method: route.method,
            path: `/api/ollama/t/{token}/api/${route.name}`,
            file: `api/ollama/t/[token]/api/${route.name}/route.ts`,
            tag: "Polar",
            summary: `${route.summary}, with a URL token`,
            changes: route.method === "POST",
            params: tokenParam,
            ...(route.body ? { body: route.body } : {}),
            responses: { 200: ok(compatAnswer("Ollama's answer; NDJSON while streaming"), false) }
        }
    ])
];

export const DOCUMENTED_ROUTES: readonly DocumentedRoute[] = [
    {
        method: "GET",
        path: "/api/v1/analytics/stats",
        file: "api/v1/analytics/stats/route.ts",
        tag: "Analytics",
        summary: "A site's visitors, pageviews and breakdowns for a range",
        description:
            "Needs deploy.manage. Ranges over 31 days come from the daily totals: source is daily and the breakdowns they do not keep are listed in unavailable.",
        changes: false,
        query: z.object({
            scopeType: z.enum(["application", "polaris", "external"]),
            scopeId: z.string().max(64).optional(),
            range: z.enum(core.VISIT_RANGES),
            filters: z.string().max(4000).optional().describe("JSON list of filters, as the Analytics address carries them"),
            compare: z.enum(core.VISIT_COMPARES).optional(),
            breakdown: z.string().max(400).optional().describe("Comma list of breakdowns; all when omitted")
        }),
        responses: { 200: ok(entity("Overview, previous totals, series and breakdowns"), false) }
    },
    {
        method: "POST",
        path: "/api/v1/analytics/identify",
        file: "api/v1/analytics/identify/route.ts",
        tag: "Analytics",
        summary: "Name a visitor of a site from a server",
        description:
            "Needs analytics.write. Traits are merged into what the site knows and never replace it; a trait sent as null is removed. An anonymousId ties an id used before sign-in to the person.",
        changes: true,
        body: core.identifyRequestSchema,
        responses: { 200: ok(z.object({ ok: z.literal(true), visitorId: z.string() }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/analytics/events",
        file: "api/v1/analytics/events/route.ts",
        tag: "Analytics",
        summary: "Record an event for a visitor from a server",
        description:
            "Needs analytics.write. The event joins the person's visit of the day; the person is made when not known yet.",
        changes: true,
        body: core.trackRequestSchema,
        responses: { 200: ok(z.object({ ok: z.literal(true) }), false) }
    },
    {
        method: "GET",
        path: "/api/v1/me",
        file: "api/v1/me/route.ts",
        tag: "Account",
        summary: "Who this key acts as",
        description: "Needs no scope. Use it to check that a key works.",
        changes: false,
        responses: {
            200: ok(
                z.object({
                    user: z.object({
                        id: z.string(),
                        name: z.string().nullable(),
                        firstName: z.string().nullable(),
                        lastName: z.string().nullable(),
                        secondLastName: z.string().nullable(),
                        email: z.string(),
                        username: z.string().nullable()
                    }),
                    key: z.object({ id: z.string(), scopes: z.array(z.string()) }),
                    instance: z.object({
                        version: z.string().nullable().describe("Short commit the running build was made from")
                    })
                }),
                false
            )
        }
    },
    {
        method: "GET",
        path: "/api/v1/me/avatar",
        file: "api/v1/me/avatar/route.ts",
        tag: "Account",
        summary: "The photo of the account this key acts as",
        description:
            "Needs no scope. Answers the image bytes; `Accept: image/png` gets a PNG. Honors `If-None-Match`.",
        changes: false,
        responses: {
            200: { description: "The photo, as an image" },
            204: { description: "No photo; draw the initials instead" },
            304: { description: "Not modified" }
        }
    },
    {
        method: "DELETE",
        path: "/api/cli/session",
        file: "api/cli/session/route.ts",
        tag: "Account",
        summary: "End a CLI sign-in",
        description:
            "Only a key issued by `plr login` can end itself; any other key is answered 409.",
        changes: true,
        responses: {
            204: { description: "Signed out" },
            409: {
                description: "This key is not a CLI sign-in",
                schema: z.object({ error: z.string() })
            }
        }
    },
    {
        method: "POST",
        path: "/api/mcp",
        file: "api/mcp/route.ts",
        tag: "MCP",
        summary: "Model Context Protocol endpoint",
        description:
            "JSON-RPC 2.0 over streamable HTTP: one message or a batch of up to 20. The tools offered follow the key's scopes.",
        changes: true,
        body: z.union([
            z
                .object({
                    jsonrpc: z.literal("2.0"),
                    id: z.union([z.string(), z.number()]).optional(),
                    method: z.string(),
                    params: z.record(z.unknown()).optional()
                })
                .passthrough(),
            z.array(z.record(z.unknown()))
        ]),
        responses: {
            200: ok(
                z.record(z.unknown()).describe("A JSON-RPC 2.0 response, or a batch of them"),
                false
            )
        }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/projects",
        file: "api/v1/deploy/projects/route.ts",
        tag: "Deploy",
        summary: "List projects",
        changes: false,
        query: formatQuery,
        responses: {
            200: ok(
                z.object({
                    projects: z.array(entity("A project with its environments and services"))
                })
            )
        }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/services",
        file: "api/v1/deploy/services/route.ts",
        tag: "Deploy",
        summary: "Find a service",
        changes: false,
        query: formatQuery.extend({ ref: schemas.serviceRefSchema }),
        responses: { 200: ok(z.object({ service: entity("The service") })) }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/services/{id}",
        file: "api/v1/deploy/services/[id]/route.ts",
        tag: "Deploy",
        summary: "Read a service",
        changes: false,
        params: serviceId,
        query: formatQuery,
        responses: { 200: ok(z.object({ service: entity("The service") })) }
    },
    {
        method: "POST",
        path: "/api/v1/deploy/services/{id}/deploy",
        file: "api/v1/deploy/services/[id]/deploy/route.ts",
        tag: "Deploy",
        summary: "Deploy a service",
        changes: true,
        params: serviceId,
        query: formatQuery,
        responses: { 202: accepted(z.object({ deploymentId: z.string() })) }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/services/{id}/deployments",
        file: "api/v1/deploy/services/[id]/deployments/route.ts",
        tag: "Deploy",
        summary: "List deployments",
        changes: false,
        params: serviceId,
        query: formatQuery,
        responses: { 200: ok(z.object({ deployments: z.array(entity("A deployment")) })) }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/services/{id}/domains",
        file: "api/v1/deploy/services/[id]/domains/route.ts",
        tag: "Deploy",
        summary: "List domains",
        changes: false,
        params: serviceId,
        query: formatQuery,
        responses: { 200: ok(z.object({ domains: z.array(entity("A domain")) })) }
    },
    {
        method: "POST",
        path: "/api/v1/deploy/services/{id}/domains",
        file: "api/v1/deploy/services/[id]/domains/route.ts",
        tag: "Deploy",
        summary: "Add a domain",
        changes: true,
        params: serviceId,
        query: formatQuery,
        body: schemas.addDomainSchema,
        responses: { 201: { description: "Created", schema: entity("The domain"), text: true } }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/services/{id}/env",
        file: "api/v1/deploy/services/[id]/env/route.ts",
        tag: "Deploy",
        summary: "List a service's variable names",
        changes: false,
        params: serviceId,
        query: formatQuery,
        responses: {
            200: ok(
                z.object({
                    variables: z.array(
                        z
                            .object({
                                key: z.string(),
                                isSecret: z.boolean(),
                                updatedAt: z.string()
                            })
                            .passthrough()
                    )
                })
            )
        }
    },
    {
        method: "PUT",
        path: "/api/v1/deploy/services/{id}/env/{name}",
        file: "api/v1/deploy/services/[id]/env/[name]/route.ts",
        tag: "Deploy",
        summary: "Create or replace a variable by name",
        changes: true,
        params: { ...serviceId, name: schemas.variableKeySchema },
        query: formatQuery,
        body: schemas.putVariableSchema,
        responses: { 200: ok(z.object({ saved: z.string(), created: z.boolean(), redeployed })) }
    },
    {
        method: "DELETE",
        path: "/api/v1/deploy/services/{id}/env/{name}",
        file: "api/v1/deploy/services/[id]/env/[name]/route.ts",
        tag: "Deploy",
        summary: "Remove a variable by name",
        changes: true,
        params: { ...serviceId, name: schemas.variableKeySchema },
        query: redeployQuery,
        responses: { 200: ok(z.object({ removed: z.string(), redeployed })) }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/services/{id}/image",
        file: "api/v1/deploy/services/[id]/image/route.ts",
        tag: "Deploy",
        summary: "Where to tag an uploaded image",
        changes: false,
        params: serviceId,
        query: formatQuery,
        responses: { 200: ok(z.object({ repository: z.string() }).passthrough()) }
    },
    {
        method: "POST",
        path: "/api/v1/deploy/services/{id}/image",
        file: "api/v1/deploy/services/[id]/image/route.ts",
        tag: "Deploy",
        summary: "Deploy an uploaded image",
        description: "The body is a gzipped image archive of at most 16 GB.",
        changes: true,
        params: serviceId,
        query: formatQuery,
        binaryBody: {
            contentType: "application/gzip",
            headers: {
                "x-polaris-commit": "The commit the image was built from",
                "x-polaris-message": "The commit message, URI-encoded"
            }
        },
        responses: { 202: accepted(z.object({ deploymentId: z.string() }).passthrough()) }
    },
    {
        method: "POST",
        path: "/api/v1/deploy/ci-token",
        file: "api/v1/deploy/ci-token/route.ts",
        tag: "Deploy",
        ownIdentity: true,
        summary: "Exchange a pipeline's identity for a key",
        description:
            "The identity GitHub Actions or GitLab CI signed for the job, addressed to polaris-deploy: and the project's id. The repository has to be trusted in the project's tokens. The key deploys that project for half an hour. No API key is needed.",
        changes: true,
        body: schemas.ciTokenSchema,
        responses: {
            201: {
                description: "Created",
                schema: z.object({ token: z.string(), expiresAt: z.string(), projectId: z.string() })
            }
        }
    },
    {
        method: "POST",
        path: "/api/v1/deploy/services/{id}/source",
        file: "api/v1/deploy/services/[id]/source/route.ts",
        tag: "Deploy",
        summary: "Deploy a folder",
        description:
            "The body is a zip of the folder, at most 200 MB. For a service that is built from uploaded folders. Every request that changes something here takes an Idempotency-Key header: sent again with the same one within a day, it is answered the same and not carried out twice.",
        changes: true,
        params: serviceId,
        query: formatQuery,
        binaryBody: {
            contentType: "application/zip",
            headers: {
                "x-polaris-name": "The folder's name, URI-encoded",
                "idempotency-key": "Any text of yours that names this deployment"
            }
        },
        responses: {
            202: accepted(z.object({ deploymentId: z.string(), files: z.number(), bytes: z.number() }))
        }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/services/{id}/logs",
        file: "api/v1/deploy/services/[id]/logs/route.ts",
        tag: "Deploy",
        summary: "Read a service's logs",
        changes: false,
        params: serviceId,
        query: formatQuery.extend({
            tail: schemas.tailSchema,
            since: z.string().max(64).optional()
        }),
        responses: { 200: ok(z.object({ log: z.string() })) }
    },
    ...(
        [
            ["restart", "restarted"],
            ["start", "started"],
            ["stop", "stopped"]
        ] as const
    ).map(([action, done]): DocumentedRoute => ({
        method: "POST",
        path: `/api/v1/deploy/services/{id}/${action}`,
        file: `api/v1/deploy/services/[id]/${action}/route.ts`,
        tag: "Deploy",
        summary: `${action[0]!.toUpperCase()}${action.slice(1)} a service`,
        changes: true,
        params: serviceId,
        query: formatQuery,
        responses: { 200: ok(z.object({ [done]: z.literal(true) })) }
    })),
    ...variableRoutes(
        "/api/v1/deploy/services/{id}",
        "api/v1/deploy/services/[id]",
        serviceId,
        "a service"
    ),
    ...variableRoutes(
        "/api/v1/deploy/environments/{id}",
        "api/v1/deploy/environments/[id]",
        uuidParam,
        "an environment"
    ),
    {
        method: "DELETE",
        path: "/api/v1/deploy/variables/{id}",
        file: "api/v1/deploy/variables/[id]/route.ts",
        tag: "Deploy",
        summary: "Remove a variable by id",
        changes: true,
        params: uuidParam,
        query: redeployQuery,
        responses: { 200: ok(z.object({ removed: z.string(), redeployed })) }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/variables/{id}/value",
        file: "api/v1/deploy/variables/[id]/value/route.ts",
        tag: "Deploy",
        summary: "Reveal a variable's value",
        changes: false,
        params: uuidParam,
        query: formatQuery,
        responses: { 200: ok(z.object({ key: z.string(), value: z.string().nullable() })) }
    },
    {
        method: "GET",
        path: "/api/v1/deploy/deployments/{id}",
        file: "api/v1/deploy/deployments/[id]/route.ts",
        tag: "Deploy",
        summary: "Read a deployment's build log",
        description: "With follow=1 the log is streamed as text/plain until the build ends.",
        changes: false,
        params: uuidParam,
        query: formatQuery.extend({
            tail: z.coerce.number().int().min(1).max(5000).optional(),
            offset: schemas.offsetSchema,
            follow: z.enum(["1", "true", "0", "false"]).optional()
        }),
        responses: { 200: ok(z.object({ log: z.string() }).passthrough()) }
    },
    {
        method: "POST",
        path: "/api/v1/deploy/deployments/{id}/cancel",
        file: "api/v1/deploy/deployments/[id]/cancel/route.ts",
        tag: "Deploy",
        summary: "Cancel a deployment",
        changes: true,
        params: uuidParam,
        query: formatQuery,
        responses: { 200: ok(z.object({ cancelled: z.string() })) }
    },
    {
        method: "POST",
        path: "/api/v1/deploy/deployments/{id}/rollback",
        file: "api/v1/deploy/deployments/[id]/rollback/route.ts",
        tag: "Deploy",
        summary: "Roll back to a deployment",
        changes: true,
        params: uuidParam,
        query: formatQuery,
        responses: { 202: accepted(z.object({ deploymentId: z.string() })) }
    },
    {
        method: "DELETE",
        path: "/api/v1/deploy/domains/{id}",
        file: "api/v1/deploy/domains/[id]/route.ts",
        tag: "Deploy",
        summary: "Remove a domain",
        changes: true,
        params: uuidParam,
        query: formatQuery,
        responses: { 200: ok(z.object({ removed: z.string() })) }
    },
    {
        method: "GET",
        path: "/api/v1/vpn/connect",
        file: "api/v1/vpn/connect/route.ts",
        tag: "Account",
        summary: "List VPN nodes",
        description: "The nodes this key's owner may use. Needs the vpn.use scope.",
        changes: false,
        responses: {
            200: ok(
                z.object({
                    nodes: z.array(
                        z.object({
                            id: z.string(),
                            name: z.string(),
                            exit: z.string(),
                            country: z.string().nullable(),
                            city: z.string().nullable(),
                            browser: z.boolean()
                        })
                    )
                }),
                false
            )
        }
    },
    {
        method: "POST",
        path: "/api/v1/vpn/connect",
        file: "api/v1/vpn/connect/route.ts",
        tag: "Account",
        summary: "Connect a device to the VPN",
        description:
            "Send only the public half of the device's WireGuard key. The same key gets the same device back. Needs the vpn.use scope.",
        changes: true,
        body: clientConnectSchema,
        responses: {
            200: ok(
                z.object({
                    deviceId: z.string(),
                    address: z.string(),
                    dns: z.array(z.string()),
                    nodePublicKey: z.string(),
                    endpoint: z.string(),
                    port: z.number().int()
                }),
                false
            )
        }
    },
    {
        method: "GET",
        path: "/api/v1/tunnels/shares",
        file: "api/v1/tunnels/shares/route.ts",
        tag: "Deploy",
        summary: "List your port shares",
        description: "Needs deploy.manage. A project key cannot share ports.",
        changes: false,
        responses: { 200: ok(z.object({ shares: z.array(entity("A port share")) }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/tunnels/shares",
        file: "api/v1/tunnels/shares/route.ts",
        tag: "Deploy",
        summary: "Share a local port with a link",
        description:
            "Needs deploy.manage. Send only the public half of the sharing end's WireGuard key. A public HTTP share with no password needs confirmPublic.",
        changes: true,
        body: core.shareCreateSchema,
        responses: { 201: { description: "Created", schema: entity("The share, its address and the tunnel to bring up") } }
    },
    {
        method: "DELETE",
        path: "/api/v1/tunnels/shares/{id}",
        file: "api/v1/tunnels/shares/[id]/route.ts",
        tag: "Deploy",
        summary: "Stop a port share and take its address down",
        changes: true,
        params: { id: z.string().uuid().describe("A share id") },
        responses: { 200: ok(z.object({ stopped: z.literal(true) }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/tunnels/shares/{id}/heartbeat",
        file: "api/v1/tunnels/shares/[id]/heartbeat/route.ts",
        tag: "Deploy",
        summary: "Keep a temporary port share up",
        description: "Send one every half minute. A temporary share whose heartbeats stop is taken down.",
        changes: false,
        params: { id: z.string().uuid().describe("A share id") },
        responses: { 200: ok(z.object({ alive: z.boolean(), endpoint: z.string().nullable() }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/messages",
        file: "api/v1/messages/route.ts",
        tag: "Polar",
        summary: "Anthropic Messages API, answered by Polar",
        description:
            "Point Claude Code at Polaris with ANTHROPIC_BASE_URL set to the origin plus /api. Needs polar.use. The model can be a tier (fable, opus, sonnet, haiku), provider/model, or automatic; your routing decides the rest.",
        changes: true,
        body: compatBody,
        responses: { 200: ok(compatAnswer("An Anthropic message, or its event stream"), false) }
    },
    {
        method: "POST",
        path: "/api/v1/messages/count_tokens",
        file: "api/v1/messages/count_tokens/route.ts",
        tag: "Polar",
        summary: "Count the tokens of a Messages request",
        changes: false,
        body: compatBody,
        responses: { 200: ok(z.object({ input_tokens: z.number().int() }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/chat/completions",
        file: "api/v1/chat/completions/route.ts",
        tag: "Polar",
        summary: "OpenAI Chat Completions, answered by Polar",
        description: "For OpenAI-compatible clients: base URL is the origin plus /api/polar/v1. Needs polar.use.",
        changes: true,
        body: compatBody,
        responses: { 200: ok(compatAnswer("A chat completion, or its event stream"), false) }
    },
    {
        method: "POST",
        path: "/api/v1/responses",
        file: "api/v1/responses/route.ts",
        tag: "Polar",
        summary: "OpenAI Responses API, answered by Polar",
        description: "What Codex speaks: base URL is the origin plus /api/polar/v1. Needs polar.use. Responses are not stored.",
        changes: true,
        body: compatBody,
        responses: { 200: ok(compatAnswer("A response, or its event stream"), false) }
    },
    {
        method: "GET",
        path: "/api/v1/models",
        file: "api/v1/models/route.ts",
        tag: "Polar",
        summary: "The models this key can address",
        changes: false,
        responses: {
            200: ok(z.object({ data: z.array(z.object({ id: z.string() }).passthrough()) }).passthrough(), false)
        }
    },
    {
        method: "GET",
        path: "/api/v1/sessions",
        file: "api/v1/sessions/route.ts",
        tag: "Polar",
        summary: "List agent sessions",
        description: "Newest first, 50 to a page. Needs agents.read.",
        changes: false,
        query: sdk.listSessionsQuery,
        responses: { 200: ok(sdk.sessionListSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions",
        file: "api/v1/sessions/route.ts",
        tag: "Polar",
        summary: "Start an agent session",
        description:
            "The prompt is its first turn. When every slot is taken it waits in line, and queuedAt is its place. Needs agents.manage.",
        changes: true,
        body: sdk.createSessionBody,
        responses: { 201: { description: "Created", schema: sdk.startedSessionSchema } }
    },
    {
        method: "GET",
        path: "/api/v1/sessions/{id}",
        file: "api/v1/sessions/[id]/route.ts",
        tag: "Polar",
        summary: "Read an agent session",
        description: "cursor is where its event stream is now: pass it as after to follow only what comes next.",
        changes: false,
        params: sessionParam,
        responses: { 200: ok(sdk.sessionDetailSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/prompt",
        file: "api/v1/sessions/[id]/prompt/route.ts",
        tag: "Polar",
        summary: "Prompt an agent session",
        changes: true,
        params: sessionParam,
        body: sdk.promptSessionBody,
        responses: { 200: ok(sdk.promptedSchema, false) }
    },
    {
        method: "GET",
        path: "/api/v1/sessions/{id}/permission",
        file: "api/v1/sessions/[id]/permission/route.ts",
        tag: "Polar",
        summary: "Read what a session is waiting on",
        description: "A tool call to allow, a plan or questions; request is null when nothing waits. Needs agents.read.",
        changes: false,
        params: sessionParam,
        responses: { 200: ok(sdk.sessionPermissionSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/permission",
        file: "api/v1/sessions/[id]/permission/route.ts",
        tag: "Polar",
        summary: "Answer what a session is waiting on",
        description: "Allow, deny or always allow; a question takes its answers. Needs agents.manage.",
        changes: true,
        params: sessionParam,
        body: sdk.answerPermissionBody,
        responses: { 200: ok(sdk.answeredPermissionSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/abort",
        file: "api/v1/sessions/[id]/abort/route.ts",
        tag: "Polar",
        summary: "Stop the turn an agent is on",
        description: "The session stays up for the next prompt.",
        changes: true,
        params: sessionParam,
        responses: { 200: ok(sdk.abortedSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/stop",
        file: "api/v1/sessions/[id]/stop/route.ts",
        tag: "Polar",
        summary: "End an agent session",
        description: "Its work is kept the way Stop on the screen keeps it.",
        changes: true,
        params: sessionParam,
        responses: { 200: ok(sdk.stoppedSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/exec",
        file: "api/v1/sessions/[id]/exec/route.ts",
        tag: "Polar",
        summary: "Run a command on a session's machine",
        description:
            "Answers when it ends or after waitSeconds, whichever is first; one still running goes on and is read by its id. Needs agents.manage.",
        changes: true,
        params: sessionParam,
        body: sdk.execBody,
        responses: { 201: { description: "Created", schema: sdk.execResultSchema } }
    },
    {
        method: "GET",
        path: "/api/v1/sessions/{id}/exec/{exec}",
        file: "api/v1/sessions/[id]/exec/[exec]/route.ts",
        tag: "Polar",
        summary: "Read a running command",
        description:
            "stdout and stderr are where to read from: pass the offsets of the last answer. Up to 1 MB of each at a time.",
        changes: false,
        params: execParam,
        query: sdk.execQuery,
        responses: { 200: ok(sdk.execResultSchema, false) }
    },
    {
        method: "DELETE",
        path: "/api/v1/sessions/{id}/exec/{exec}",
        file: "api/v1/sessions/[id]/exec/[exec]/route.ts",
        tag: "Polar",
        summary: "End a running command",
        description:
            "Everything it started ends with it.",
        changes: true,
        params: execParam,
        responses: { 200: ok(sdk.endedSchema, false) }
    },
    {
        method: "GET",
        path: "/api/v1/sessions/{id}/ports",
        file: "api/v1/sessions/[id]/ports/route.ts",
        tag: "Polar",
        summary: "List what listens on a session's machine",
        description: "The TCP ports of the web servers running there. Needs agents.manage.",
        changes: false,
        params: sessionParam,
        responses: { 200: ok(sdk.sessionPortsSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/copy",
        file: "api/v1/sessions/[id]/copy/route.ts",
        tag: "Polar",
        summary: "Copy a session's machine",
        description:
            "Starts up to five sessions on copies of this one's machine, each with the task given. Answers before they start; one that fails is said on this session. Needs agents.manage.",
        changes: true,
        params: sessionParam,
        body: sdk.copyBody,
        responses: { 202: { description: "Accepted", schema: sdk.copyingSchema } }
    },
    {
        method: "GET",
        path: "/api/v1/sessions/{id}/files",
        file: "api/v1/sessions/[id]/files/route.ts",
        tag: "Polar",
        summary: "List a folder on a session's machine",
        description:
            "A full path, or one from the checkout. 10,000 entries at most.",
        changes: false,
        params: sessionParam,
        query: sdk.folderQuery,
        responses: { 200: ok(sdk.fileListSchema, false) }
    },
    {
        method: "DELETE",
        path: "/api/v1/sessions/{id}/files",
        file: "api/v1/sessions/[id]/files/route.ts",
        tag: "Polar",
        summary: "Remove a file or folder",
        description:
            "A folder goes with everything in it.",
        changes: true,
        params: sessionParam,
        query: sdk.fileQuery,
        responses: { 200: ok(sdk.removedFileSchema, false) }
    },
    {
        method: "GET",
        path: "/api/v1/sessions/{id}/files/content",
        file: "api/v1/sessions/[id]/files/content/route.ts",
        tag: "Polar",
        summary: "Read a file",
        description:
            "Answers the file's bytes.",
        changes: false,
        params: sessionParam,
        query: sdk.fileQuery,
        responses: { 200: { description: "The file" } }
    },
    {
        method: "PUT",
        path: "/api/v1/sessions/{id}/files/content",
        file: "api/v1/sessions/[id]/files/content/route.ts",
        tag: "Polar",
        summary: "Write a file",
        description:
            "The body is the file as it is, 512 MB at most. Folders on the way are made, and a file already there is replaced once all of it arrived.",
        changes: true,
        params: sessionParam,
        query: sdk.fileQuery,
        binaryBody: { contentType: "application/octet-stream", headers: {} },
        responses: { 200: ok(sdk.writtenFileSchema, false) }
    },
    {
        method: "POST",
        path: "/api/v1/store/values",
        file: "api/v1/store/values/route.ts",
        tag: "Deploy",
        summary: "Read and write values",
        description:
            "Values an environment's apps keep by name: get, set, delete, increment, expire and list. Send one operation, or up to 100 to run in order. A value is any JSON up to 1 MB. Uses the environment's own key, from Project > Settings > Storage for your apps.",
        changes: true,
        body: store.operationsSchema,
        responses: { 200: ok(store.operationsAnswer, false) }
    },
    {
        method: "GET",
        path: "/api/v1/store/files",
        file: "api/v1/store/files/route.ts",
        tag: "Deploy",
        summary: "List stored files",
        description:
            "By name. next is the after of the following page. Uses the environment's own key.",
        changes: false,
        query: store.fileListQuery,
        responses: { 200: ok(store.fileListAnswer, false) }
    },
    {
        method: "POST",
        path: "/api/v1/store/files",
        file: "api/v1/store/files/route.ts",
        tag: "Deploy",
        summary: "Copy, publish or link a file",
        description:
            "copy makes another with the same bytes, visibility decides whether anybody with its address may read it, and link makes an address that stops working. Uses the environment's own key.",
        changes: true,
        body: store.fileActionSchema,
        responses: { 200: ok(store.fileActionAnswer, false) }
    },
    {
        method: "DELETE",
        path: "/api/v1/store/files",
        file: "api/v1/store/files/route.ts",
        tag: "Deploy",
        summary: "Remove a stored file",
        description:
            "removed is false when there was none. Uses the environment's own key.",
        changes: true,
        query: store.fileQuery,
        responses: { 200: ok(store.fileRemoved, false) }
    },
    {
        method: "GET",
        path: "/api/v1/store/files/content",
        file: "api/v1/store/files/content/route.ts",
        tag: "Deploy",
        summary: "Read a stored file",
        description:
            "Answers its bytes, or the range asked for. Uses the environment's own key.",
        changes: false,
        query: store.fileQuery,
        responses: { 200: { description: "The file" } }
    },
    {
        method: "PUT",
        path: "/api/v1/store/files/content",
        file: "api/v1/store/files/content/route.ts",
        tag: "Deploy",
        summary: "Write a stored file",
        description:
            "The body is the file as it is, and Content-Type is kept with it. One already there is replaced once all of the new one has arrived. Uses the environment's own key.",
        changes: true,
        query: store.fileWriteQuery,
        binaryBody: { contentType: "application/octet-stream", headers: {} },
        responses: { 201: { description: "Created", schema: store.storedFile } }
    },
    {
        method: "POST",
        path: "/api/v1/email",
        file: "api/v1/email/route.ts",
        tag: "Email",
        summary: "Send an email",
        description:
            "Through a mail server Polaris runs, as an address at one of its domains. Send an Idempotency-Key header to be able to repeat the request safely. An address that bounced or complained before is skipped and listed. Needs mailserver.send, or the project's own key.",
        changes: true,
        body: sendEmailSchema,
        responses: {
            202: {
                description: "Accepted",
                schema: z.object({
                    id: z.string().uuid(),
                    status: z.enum(MESSAGE_STATUSES),
                    skipped: z.array(z.string())
                })
            }
        }
    },
    {
        method: "GET",
        path: "/api/v1/email/{id}",
        file: "api/v1/email/[id]/route.ts",
        tag: "Email",
        summary: "Read what became of an email",
        description: "Kept for 90 days. Needs mailserver.send, or the project's own key.",
        changes: false,
        params: { id: z.string().uuid().describe("The id sending it answered") },
        responses: {
            200: ok(
                z.object({
                    id: z.string().uuid(),
                    from: z.string(),
                    subject: z.string(),
                    status: z.enum(MESSAGE_STATUSES),
                    error: z.string().nullable(),
                    project: z.string().nullable(),
                    opens: z.number().int(),
                    openedAt: z.string().nullable(),
                    clicks: z.number().int(),
                    clickedAt: z.string().nullable(),
                    createdAt: z.string(),
                    recipients: z.array(
                        z.object({
                            address: z.string(),
                            kind: z.enum(["to", "cc", "bcc"]),
                            status: z.enum(RECIPIENT_STATUSES),
                            detail: z.string().nullable()
                        })
                    )
                }),
                false
            )
        }
    },
    {
        method: "GET",
        path: "/api/v1/email/received",
        file: "api/v1/email/received/route.ts",
        tag: "Email",
        summary: "List received emails",
        description:
            "Emails that arrived at the project's own addresses, oldest first, kept for 30 days. Pass the last id as after to ask only for newer ones. Needs mailserver.send, or the project's own key.",
        changes: false,
        query: receivedQuery,
        responses: {
            200: ok(
                z.object({
                    emails: z.array(receivedEmail.extend({ attachments: z.boolean() })),
                    next: z.string().uuid().nullable()
                }),
                false
            )
        }
    },
    {
        method: "GET",
        path: "/api/v1/email/received/{id}",
        file: "api/v1/email/received/[id]/route.ts",
        tag: "Email",
        summary: "Read a received email",
        description:
            "Its text, HTML and attachments in base64. The HTML is as its writer sent it: clean it before showing it. Needs mailserver.send, or the project's own key.",
        changes: false,
        params: { id: z.string().uuid().describe("The id the webhook or the list gave") },
        responses: {
            200: ok(
                receivedEmail.extend({
                    to: z.array(emailPerson),
                    cc: z.array(emailPerson),
                    replyTo: z.array(emailPerson),
                    messageId: z.string().nullable(),
                    inReplyTo: z.string().nullable(),
                    text: z.string(),
                    html: z.string().nullable(),
                    attachments: z.array(
                        z.object({
                            filename: z.string(),
                            contentType: z.string(),
                            contentId: z.string().nullable(),
                            size: z.number().int(),
                            content: z.string()
                        })
                    )
                }),
                false
            )
        }
    },
    {
        method: "POST",
        path: "/api/v1/email/check",
        file: "api/v1/email/check/route.ts",
        tag: "Email",
        summary: "Check an email address",
        description:
            "Whether it is written correctly, its domain takes mail and it has not bounced or complained before. Nothing is sent to it; deliverable is null when its domain could not be looked up. Needs mailserver.send, or the project's own key.",
        changes: false,
        body: checkEmailSchema,
        responses: {
            200: ok(
                z.object({
                    address: z.string(),
                    deliverable: z.boolean().nullable(),
                    problem: z.enum(["address", "domain", "suppressed"]).nullable()
                }),
                false
            )
        }
    },
    {
        method: "GET",
        path: "/api/v1/apps",
        file: "api/v1/apps/route.ts",
        tag: "Polar",
        summary: "List AI apps",
        description:
            "This account's apps with their rules and limits. Needs polar.apps; a key that belongs to an app is refused.",
        changes: false,
        responses: { 200: ok(z.object({ apps: z.array(entity("An AI app")) }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/apps",
        file: "api/v1/apps/route.ts",
        tag: "Polar",
        summary: "Create an AI app",
        description:
            "rules sets which connections and models the app may use, in what order, its model names and limits. Connection ids come from /api/v1/apps/connections. Needs polar.apps.",
        changes: true,
        body: appCreateSchema,
        responses: { 201: { description: "Created", schema: z.object({ app: entity("An AI app") }) } }
    },
    {
        method: "PUT",
        path: "/api/v1/apps/{id}",
        file: "api/v1/apps/[id]/route.ts",
        tag: "Polar",
        summary: "Change an AI app",
        description: "A field left out keeps what is stored. Needs polar.apps.",
        changes: true,
        params: uuidParam,
        body: appChangeSchema,
        responses: { 200: ok(z.object({ app: entity("An AI app") })) }
    },
    {
        method: "GET",
        path: "/api/v1/apps/connections",
        file: "api/v1/apps/connections/route.ts",
        tag: "Polar",
        summary: "List what an AI app may use",
        changes: false,
        responses: { 200: ok(z.object({ connections: z.array(entity("A connection")) }), false) }
    },
    {
        method: "GET",
        path: "/api/v1/environments",
        file: "api/v1/environments/route.ts",
        tag: "Polar",
        summary: "List Code environments",
        description:
            "The key owner's own and the organization's. Secrets are listed by name only; their values are never returned. Needs agents.read.",
        changes: false,
        responses: { 200: ok(z.object({ environments: z.array(entity("A Code environment")) }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/environments",
        file: "api/v1/environments/route.ts",
        tag: "Polar",
        summary: "Create a Code environment",
        description:
            "networkAccess none, limited or unrestricted; allowedHosts exact host names; variables as .env text; secrets.set by name; networkSecrets.set by name with host, header, prefix and value, added by the session's proxy and never visible to the agent. An organization one needs agents.environments. Needs agents.manage.",
        changes: true,
        body: environmentInputSchema,
        responses: { 201: { description: "Created", schema: z.object({ environment: entity("A Code environment") }) } }
    },
    {
        method: "GET",
        path: "/api/v1/environments/{id}",
        file: "api/v1/environments/[id]/route.ts",
        tag: "Polar",
        summary: "Read a Code environment",
        changes: false,
        params: { id: z.string().uuid().describe("An environment id") },
        responses: { 200: ok(z.object({ environment: entity("A Code environment") }), false) }
    },
    {
        method: "PUT",
        path: "/api/v1/environments/{id}",
        file: "api/v1/environments/[id]/route.ts",
        tag: "Polar",
        summary: "Change a Code environment",
        description:
            "Every field, as on create; secrets as changes (secrets.set, secrets.remove). Sessions take the change the next time they start.",
        changes: true,
        params: { id: z.string().uuid().describe("An environment id") },
        body: environmentInputSchema,
        responses: { 200: ok(z.object({ environment: entity("A Code environment") }), false) }
    },
    {
        method: "DELETE",
        path: "/api/v1/environments/{id}",
        file: "api/v1/environments/[id]/route.ts",
        tag: "Polar",
        summary: "Delete a Code environment",
        description: "Refused while a session that has not ended runs in it.",
        changes: true,
        params: { id: z.string().uuid().describe("An environment id") },
        responses: { 200: ok(z.object({ deleted: z.literal(true) }), false) }
    },
    {
        method: "GET",
        path: "/api/v1/sessions/{id}/events",
        file: "api/v1/sessions/[id]/events/route.ts",
        tag: "Polar",
        summary: "Follow an agent session",
        description:
            "Server-Sent Events: session, event, message and, once it ends, end. Every frame's id is a cursor; reconnect with Last-Event-ID and nothing is sent twice.",
        changes: false,
        params: sessionParam,
        query: sdk.sessionEventsQuery,
        responses: { 200: { description: "OK", text: true } }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/tags",
        file: "api/v1/sessions/[id]/tags/route.ts",
        tag: "Polar",
        summary: "Tag an agent session",
        description: "Adds and removes your own tags on a session you started; at most ten. Needs agents.manage.",
        changes: true,
        params: sessionParam,
        body: lifecycle.sessionTagsBody,
        responses: { 200: ok(z.object({ tags: z.array(z.string()) }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/archive",
        file: "api/v1/sessions/[id]/archive/route.ts",
        tag: "Polar",
        summary: "Archive or unarchive an agent session",
        description: "Only a finished session can be archived. archived: false brings it back. Needs agents.manage.",
        changes: true,
        params: sessionParam,
        body: lifecycle.sessionArchiveBody,
        responses: { 200: ok(z.object({ archived: z.boolean() }), false) }
    },
    {
        method: "POST",
        path: "/api/v1/sessions/{id}/message",
        file: "api/v1/sessions/[id]/message/route.ts",
        tag: "Polar",
        summary: "Send a message into an agent session",
        description:
            "Waits behind a running turn instead of typing into it, and starts a finished session again. from names another of your sessions as the sender. Needs agents.manage.",
        changes: true,
        params: sessionParam,
        body: lifecycle.sessionMessageBody,
        responses: { 200: ok(z.object({ delivery: z.enum(["sent", "queued", "reopened"]) }), false) }
    },
    {
        method: "POST",
        path: "/api/alerts/{id}",
        file: "api/alerts/[id]/route.ts",
        tag: "Alerts",
        topicSecret: true,
        summary: "Post an alert to an automation",
        description:
            "Polaris' JSON, with the alert address's secret as a bearer token. The automation whose trigger owns the address runs. ntfy's JSON publish is also taken here, with the secret as its topic field. Unknown fields are refused.",
        changes: true,
        params: { id: z.string().uuid().describe("The alert address's id.") },
        body: nativeAlertSchema,
        responses: { 200: ok(alertAnswer, false) }
    },
    {
        method: "POST",
        path: "/api/alerts/{id}/{token}",
        file: "api/alerts/[id]/[token]/route.ts",
        tag: "Alerts",
        topicSecret: true,
        summary: "Post an alert the ntfy way",
        description:
            "The body is the message; the rest goes in headers or the query. With the token message, it is Gotify's create-message, the secret as ?token= or X-Gotify-Key.",
        changes: true,
        params: {
            id: z.string().uuid().describe("The alert address's id."),
            token: z.string().describe("The alert address's secret.")
        },
        binaryBody: {
            contentType: "text/plain",
            headers: {
                Title: "The alert's title.",
                Priority: "1-5, or min, low, default, high, urgent.",
                Tags: "Comma-separated tags.",
                Click: "An http or https link the alert opens.",
                Actions: "View actions: view, Label, https://link; separated by semicolons.",
                Markdown: "yes to render the message as Markdown.",
                "X-Dedup-Key": "Repeats with the same key fold into one alert for an hour."
            }
        },
        responses: { 200: ok(alertAnswer, false) }
    },
    ...GATEWAY_ROUTES
];

/** One compiled matcher per documented path, most specific first: a literal
 *  segment outranks a `{param}` in the same position. */
const MATCHERS = DOCUMENTED_ROUTES.map((route) => ({
    route,
    pattern: new RegExp(`^${route.path.replace(/\{[^}]+\}/g, "[^/]+")}/?$`),
    params: (route.path.match(/\{/g) ?? []).length
})).sort((a, b) => a.params - b.params);

/** The documented route a request landed on, or null for one this list does not hold. */
export function matchDocumentedRoute(method: string, pathname: string): DocumentedRoute | null {
    const upper = method.toUpperCase();
    for (const { route, pattern } of MATCHERS) {
        if (route.method === upper && pattern.test(pathname)) return route;
    }
    return null;
}
