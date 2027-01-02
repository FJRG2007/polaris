/**
 * Every provider a person can connect, asked through the real server: a
 * production build whose outgoing calls are sent to strict scripted providers
 * (stub/redirect.mjs, stub/providers-stub.mjs). The list is the product's own,
 * so a provider added to the catalog is covered without touching this file.
 * Calls go through Polar's API, which plans and shapes a call exactly as a chat
 * does. See .github/workflows/polar-providers-e2e.yml.
 */

import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { generateKeyPairSync } from "node:crypto";
import { createApiKeySchema } from "@polaris/core";
import * as modelKeys from "@/lib/agents/model-keys";
import * as cloud from "@/lib/agents/cloud-credentials";
import { writeOAuthSecret } from "@/lib/agents/provider-oauth";
import { polarServesProvider } from "@/lib/polar/models";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GATEWAY_SLUG, modelProviders } from "@/lib/agents/agent-providers";
import { assignRole, createApiKey, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

/** Not asked here, each with where it is covered.
 *  Printed with the table, never silent. */
const LEFT_OUT: Readonly<Record<string, string>> = {
    [GATEWAY_SLUG]: "covered by gateway.e2e",
    gitlab: "covered by signins.e2e"
};

const PICTURE =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const keyOf = (slug: string) => `e2e-key--${slug}--x`;

/** The stored secret of a cloud account, in fixture values. */
function cloudSecret(slug: string): string {
    const token = keyOf(slug);
    const account = "0123456789abcdef0123456789abcdef";
    const fixtures: Record<string, () => unknown> = {
        "amazon-bedrock": () => ({ provider: slug, method: "api-key", apiKey: token, region: "us-east-1" }),
        azure: () => ({
            provider: slug,
            method: "key",
            endpoint: "https://e2e.openai.azure.com",
            apiKey: token,
            deployments: ["e2e-chat"]
        }),
        "google-vertex": () => ({
            provider: slug,
            method: "service-account",
            project: "e2e-project",
            location: "us-central1",
            serviceAccount: {
                type: "service_account",
                project_id: "e2e-project",
                private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
                    type: "pkcs8",
                    format: "pem"
                }),
                client_email: "e2e@e2e-project.iam.gserviceaccount.com"
            }
        }),
        "snowflake-cortex": () => ({ provider: slug, method: "pat", account: "e2e-account", token }),
        digitalocean: () => ({ provider: slug, method: "key", token }),
        databricks: () => ({ provider: slug, method: "pat", host: "e2e.cloud.databricks.com", token }),
        watsonx: () => ({
            provider: slug,
            method: "key",
            ibmRegion: "us-south",
            projectId: "00000000-0000-4000-8000-000000000000",
            apiKey: token
        }),
        "cloudflare-ai-gateway": () => ({ provider: slug, method: "pat", accountId: account, gatewayId: "e2e", token }),
        neon: () => ({ provider: slug, method: "pat", gatewayHost: "e2e.ai.us-east-2.aws.neon.tech", token }),
        infomaniak: () => ({ provider: slug, method: "pat", productId: "1", token }),
        "sap-ai-core": () => ({
            provider: slug,
            method: "service-key",
            serviceKey: {
                clientid: "e2e-client",
                clientsecret: token,
                url: "https://e2e.authentication.eu10.hana.ondemand.com",
                serviceurls: { AI_API_URL: "https://api.ai.e2e.hana.ondemand.com" }
            }
        })
    };
    const made = fixtures[slug];
    if (!made) throw new Error(`no fixture credential for the cloud provider ${slug}: add one here`);
    return cloud.writeCloudSecret(cloud.cloudCredentialSchema.parse(made()));
}

function secretFor(slug: string): string {
    // A Copilot sign-in as its device flow stores it: a token with no end.
    if (slug === "github-copilot") return writeOAuthSecret({ access: keyOf(slug), refresh: "", expires: 0 });
    if (cloud.isCloudProvider(slug)) return cloudSecret(slug);
    if (slug === "cloudflare-workers-ai") return `0123456789abcdef0123456789abcdef:${keyOf(slug)}`;
    return keyOf(slug);
}

/** The catalog rows a provider is listed from, as a fresh install would read them. */
function modelIds(prefix: string): string[] {
    if (prefix === "amazon-bedrock") return ["amazon.nova-lite-v1:0"];
    if (prefix === "google-vertex") return ["gemini-e2e"];
    // Cortex reads pictures and takes tools only on its Claude and OpenAI models.
    if (prefix === "snowflake-cortex") return ["claude-e2e"];
    return ["e2e-chat"];
}

const providers = modelProviders()
    .map((entry) => ({ slug: entry.slug, prefix: entry.modelPrefix }))
    .filter((entry) => polarServesProvider(entry.slug) && !(entry.slug in LEFT_OUT));

const CHECKS = ["answer", "stream", "tool", "image", "json", "schema", "cut", "overload", "429", "401"] as const;
type Check = (typeof CHECKS)[number];
const results = new Map<string, Partial<Record<Check, string>>>();

let userId = "";
let api = "";
let listed: string[] = [];

async function connect(slug: string): Promise<void> {
    await prisma.userModelKey.deleteMany({ where: { userId, provider: slug } });
    await modelKeys.createModelKey(userId, { provider: slug, name: slug, secret: secretFor(slug), config: {} });
}

beforeAll(async () => {
    await seedDefaultRoles();
    ({ id: userId } = await provisionUser(createAuth(), {
        email: "providers@example.com",
        name: "Providers",
        username: "providers",
        password: process.env.E2E_PASSWORD ?? ""
    }));
    await setUserAdmin(userId);
    await assignRole(userId, "admin");
    for (const { slug, prefix } of providers) {
        for (const modelId of modelIds(prefix)) {
            const row = { slug: `${prefix}/${modelId}`, provider: prefix, modelId, name: modelId, attachment: true };
            await prisma.agentModel.upsert({ where: { slug: row.slug }, create: row, update: row });
        }
        await connect(slug);
    }
    api = (await createApiKey(userId, createApiKeySchema.parse({ name: "providers e2e", scopes: ["polar.use"] }))).secret;
    const response = await fetch(`${s.BASE_URL}/api/v1/models`, { headers: { authorization: `Bearer ${api}` } });
    const body = (await response.json()) as { data?: { id: string }[] };
    listed = (body.data ?? []).map((model) => model.id);
});

afterAll(async () => {
    const table = [...results].map(([provider, row]) => ({
        provider,
        ...Object.fromEntries(CHECKS.map((check) => [check, row[check] ?? "-"]))
    }));
    console.table(table);
    console.log(`Not asked: ${Object.entries(LEFT_OUT).map(([slug, why]) => `${slug} (${why})`).join(", ")}`);
    await prisma.$disconnect();
});

interface Reply {
    status: number;
    text: string;
    retryAfter: number;
}

const SCHEMA = {
    type: "object",
    properties: { verdict_e2e: { type: "string" } },
    required: ["verdict_e2e"],
    additionalProperties: false
};

async function ask(model: string, content: unknown, over: object = {}, history: object[] = []): Promise<Reply> {
    const response = await fetch(`${s.BASE_URL}/api/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${api}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content }, ...history], ...over }),
        signal: AbortSignal.timeout(90_000)
    });
    const retryAfter = Number(response.headers.get("retry-after"));
    const text = await response.text();
    if (text.includes("Too many requests to Polar") || text.includes("Too many requests with this key"))
        throw new Error("Polaris's own limit answered, not the provider");
    return { status: response.status, text, retryAfter };
}

const TOOLS = [
    {
        type: "function",
        function: { name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } } }
    }
];

const json = (reply: Reply) => {
    expect(reply.status, reply.text.slice(0, 600)).toBe(200);
    return JSON.parse(reply.text) as {
        choices: { message: { content: string | null; tool_calls?: { id: string; function: { arguments: string } }[] } }[];
        usage?: { prompt_tokens: number };
    };
};

const checks: Record<Check, (model: string, slug: string) => Promise<void>> = {
    async answer(model, slug) {
        const body = json(await ask(model, "SCN-ANSWER"));
        expect(body.choices[0]!.message.content).toBe(`ACK ${slug}`);
        expect(body.usage?.prompt_tokens).toBe(11);
    },
    async stream(model, slug) {
        const reply = await ask(model, "SCN-ANSWER", { stream: true, stream_options: { include_usage: true } });
        expect(reply.status, reply.text.slice(0, 600)).toBe(200);
        expect(reply.text).toContain(slug.slice(1));
        expect(reply.text).toContain('"finish_reason":"stop"');
        // The counts a provider only sends when asked: limits and costs read them.
        expect(reply.text).toContain('"prompt_tokens":11');
    },
    async tool(model, slug) {
        const first = json(await ask(model, "SCN-TOOL", { tools: TOOLS })).choices[0]!.message;
        const call = first.tool_calls?.[0];
        expect(call, JSON.stringify(first)).toBeDefined();
        expect(JSON.parse(call!.function.arguments)).toEqual({ city: "Oslo" });
        const second = await ask(model, "SCN-TOOL", { tools: TOOLS }, [
            { role: "assistant", content: null, tool_calls: first.tool_calls },
            { role: "tool", tool_call_id: call!.id, content: "RESULT-7c" }
        ]);
        expect(json(second).choices[0]!.message.content).toBe(`ACK ${slug} tool`);
    },
    async image(model, slug) {
        const reply = await ask(model, [
            { type: "text", text: "SCN-IMAGE" },
            { type: "image_url", image_url: { url: PICTURE } }
        ]);
        expect(json(reply).choices[0]!.message.content).toBe(`ACK ${slug} image`);
    },
    async json(model, slug) {
        const reply = await ask(model, "SCN-ANSWER", { response_format: { type: "json_object" } });
        expect(json(reply).choices[0]!.message.content).toContain(slug);
    },
    async schema(model, slug) {
        const reply = await ask(model, "SCN-SCHEMA", {
            response_format: { type: "json_schema", json_schema: { name: "verdict", schema: SCHEMA, strict: true } }
        });
        expect(JSON.parse(json(reply).choices[0]!.message.content ?? "")).toEqual({ verdict_e2e: slug });
    },
    async cut(model) {
        const reply = await ask(model, "SCN-CUT", { stream: true });
        // Half an answer is never reported as a whole one.
        expect(reply.text).not.toContain('"finish_reason":"stop"');
    },
    async overload(model, slug) {
        await connect(slug);
        const reply = await ask(model, "SCN-529");
        expect(reply.status, reply.text.slice(0, 600)).toBeGreaterThanOrEqual(429);
    },
    async "429"(model, slug) {
        await connect(slug);
        const reply = await ask(model, "SCN-429");
        expect(reply.status, reply.text.slice(0, 600)).toBe(429);
        // The two minutes the provider named, from wherever it put them.
        expect(reply.retryAfter).toBeGreaterThan(100);
        expect(reply.retryAfter).toBeLessThanOrEqual(121);
    },
    async "401"(model, slug) {
        await connect(slug);
        const reply = await ask(model, "SCN-401");
        expect(reply.status, reply.text.slice(0, 600)).toBeGreaterThanOrEqual(400);
        // The key itself is never repeated back.
        expect(reply.text).not.toContain(keyOf(slug));
    }
};

describe("every provider, through the real server", () => {
    it.each(providers)("$slug", { timeout: 300_000 }, async ({ slug }) => {
        const row: Partial<Record<Check, string>> = {};
        results.set(slug, row);
        const model = listed.includes(`${slug}/e2e-chat`) ? `${slug}/e2e-chat` : listed.find((id) => id.startsWith(`${slug}/`));
        expect(model, `${slug} lists no model`).toBeDefined();
        const failures: string[] = [];
        for (const check of CHECKS) {
            try {
                // A hundred providers on one account in minutes: Polaris's own limit
                // is not what is being asked about, and its 429 must never pass for theirs.
                await prisma.rateLimitCounter.deleteMany({ where: { key: { startsWith: "polar-" } } });
                await checks[check](model!, slug);
                row[check] = "ok";
            } catch (error) {
                row[check] = "FAIL";
                failures.push(`${check}: ${error instanceof Error ? error.message.slice(0, 500) : String(error)}`);
            }
        }
        expect(failures).toEqual([]);
    });
});

/** One conversation carried across every wire and back to the first, with a
 *  picture, a tool call, its result and a model's reasoning in its history. */
const WALK = ["groq", "anthropic", "openai", "google-ai", "mistral", "amazon-bedrock", "google-vertex", "openrouter", "groq"];

describe("changing provider in the middle of a conversation", () => {
    it("loses nothing and is refused by nobody", { timeout: 300_000 }, async () => {
        const history: object[] = [];
        for (const [turn, slug] of [...WALK, ...WALK].entries()) {
            await connect(slug);
            const model = listed.includes(`${slug}/e2e-chat`) ? `${slug}/e2e-chat` : listed.find((id) => id.startsWith(`${slug}/`));
            const content =
                turn === 0
                    ? [
                          { type: "text", text: "SCN-TOOL" },
                          { type: "image_url", image_url: { url: PICTURE } }
                      ]
                    : `SCN-ANSWER turn ${turn}`;
            history.push({ role: "user", content });
            const send = async () => {
                const response = await fetch(`${s.BASE_URL}/api/v1/chat/completions`, {
                    method: "POST",
                    headers: { authorization: `Bearer ${api}`, "content-type": "application/json" },
                    body: JSON.stringify({ model, messages: history, tools: TOOLS }),
                    signal: AbortSignal.timeout(90_000)
                });
                return json({ status: response.status, text: await response.text(), retryAfter: 0 }).choices[0]!.message;
            };
            let message = await send();
            if (message.tool_calls?.length) {
                history.push({
                    role: "assistant",
                    content: null,
                    reasoning_content: "Reading the weather.",
                    tool_calls: message.tool_calls
                });
                history.push({ role: "tool", tool_call_id: message.tool_calls[0]!.id, content: "RESULT-7c" });
                message = await send();
            }
            expect(message.content, `turn ${turn} on ${slug}`).toContain(`ACK ${slug}`);
            history.push({ role: "assistant", content: message.content });
        }
    });
});
