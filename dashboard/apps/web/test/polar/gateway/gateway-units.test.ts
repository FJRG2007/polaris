/**
 * The gateway's server pieces on mocked stores: embedding failover kept
 * inside one family, per-credential admission, the usage report's shape and
 * its owner scoping, the snippets and their words, and provider health.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = { calls: [] as { model: string; args: Record<string, unknown> }[], limited: new Set<string>() };

vi.mock("@polaris/db", () => {
    const record = (model: string, answer: unknown) => async (args: Record<string, unknown>) => {
        db.calls.push({ model, args });
        return typeof answer === "function" ? (answer as (a: Record<string, unknown>) => unknown)(args) : answer;
    };
    return {
        prisma: {
            polarUsage: {
                aggregate: record("aggregate", { _count: { _all: 7 }, _sum: { inputTokens: 100, outputTokens: 50 } }),
                count: record("count", 2),
                groupBy: record("groupBy", (args: { by: string[]; where: { cached?: boolean } }) => {
                    if (args.by[0] === "provider") return [{ provider: "openai", _count: { _all: 7 }, _sum: { inputTokens: 100, outputTokens: 50 } }];
                    if (args.by[0] === "profileId") return [{ profileId: "p1", _count: { _all: 9 }, _sum: { inputTokens: 300, outputTokens: 0, costUsd: 3.9 } }];
                    if (args.where.cached) return [{ apiKeyId: "k1", urlTokenId: null, _count: { _all: 2 } }];
                    return [{ apiKeyId: "k1", urlTokenId: null, _count: { _all: 7 }, _sum: { inputTokens: 100, outputTokens: 50, costUsd: 1.25 } }];
                })
            },
            apiKey: { findMany: record("apiKey", [{ id: "k1", name: "CI", prefix: "plk_a" }]) },
            polarGatewayKey: {
                findMany: record("binding", [{ apiKeyId: "k1", profile: { id: "p1", name: "Support", monthlyTokens: 1000, monthlyRequests: 10, monthlyUsd: 5 } }])
            },
            polarGatewayToken: { findMany: record("token", []) }
        }
    };
});
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string) => ({ ok: !db.limited.has(key), retryAfterMs: 1500 })
}));
vi.mock("@/lib/polar/access", () => ({ polarKeySources: async () => new Map(), polarCredentialsFor: async () => [] }));

const { UNRESTRICTED } = await import("@/lib/polar/company/rules");
const { embedWithFailover, embeddingFamilyOf, memberOrder, usableFamilies, EMBEDDING_FAMILIES } = await import("@/lib/polar/gateway/embeddings");
const { gatewayAdmission, credentialBucket, profileModel, withProfilePrompt } = await import("@/lib/polar/gateway/call");
const { gatewayUsageReport, monthOf, nextMonthStart } = await import("@/lib/polar/gateway/usage-report");
const { SNIPPET_IDS, gatewayBases, gatewaySnippets } = await import("@/lib/polar/gateway/snippets");
const { providerHealth } = await import("@/lib/mcp/tools/gateway");
const { translatorFor } = await import("@/lib/i18n/translate");

beforeEach(() => {
    db.calls = [];
    db.limited = new Set();
});

const access = { use: true, spend: true, servers: false, web: false, connectors: false, zenStandInEveryone: false };

function deps(failures: Record<string, unknown>, held: string[]) {
    const asked: string[] = [];
    return {
        asked,
        deps: {
            sources: async () => new Set(held),
            credentials: async (_userId: string, provider: string) => [
                { provider, source: "own" as const, secret: "s", baseUrl: null, gatewayModel: null, keyId: `${provider}-key` }
            ],
            limitReached: async () => false,
            modelFor: (member: { provider: string; model: string }) => ({ member }) as never,
            embed: async (model: unknown) => {
                const member = (model as { member: { provider: string; model: string } }).member;
                asked.push(`${member.provider}/${member.model}`);
                const failure = failures[member.provider];
                if (failure) throw failure;
                return { embeddings: [[0.1, 0.2]], tokens: 4 };
            }
        }
    };
}

const refused = (status: number) => Object.assign(new Error("refused"), { statusCode: status, name: "AI_APICallError" });

describe("embedding families", () => {
    it("name a family by its id or by any member", () => {
        expect(embeddingFamilyOf("text-embedding-3-small")?.id).toBe("text-embedding-3-small");
        expect(embeddingFamilyOf("openrouter/openai/text-embedding-3-small")?.id).toBe("text-embedding-3-small");
        expect(embeddingFamilyOf("mistral-embed:latest")?.id).toBe("mistral-embed");
        expect(embeddingFamilyOf("gpt-5")).toBeNull();
        const family = embeddingFamilyOf("text-embedding-3-small")!;
        expect(memberOrder(family, "openrouter/openai/text-embedding-3-small")[0]!.provider).toBe("openrouter");
        for (const entry of EMBEDDING_FAMILIES) expect(entry.dimensions).toBeGreaterThan(0);
        expect(usableFamilies(new Set(["mistral"])).map((entry) => entry.id)).toEqual(["mistral-embed", "codestral-embed"]);
    });

    it("fail over to the next member of the same family", async () => {
        const { deps: walk, asked } = deps({ openai: refused(429) }, ["openai", "openrouter"]);
        const answer = await embedWithFailover("u1", access, "text-embedding-3-small", ["a"], undefined, new AbortController().signal, walk);
        expect(asked).toEqual(["openai/text-embedding-3-small", "openrouter/openai/text-embedding-3-small"]);
        expect(answer).toMatchObject({ member: { provider: "openrouter" }, tokens: 4 });
    });

    it("never answer from another family when every member is refused", async () => {
        const { deps: walk, asked } = deps({ openai: refused(503), openrouter: refused(503) }, ["openai", "openrouter", "mistral"]);
        const answer = await embedWithFailover("u1", access, "text-embedding-3-small", ["a"], undefined, new AbortController().signal, walk);
        expect(answer).toMatchObject({ kind: "failed" });
        expect(asked.every((id) => id.includes("text-embedding-3-small"))).toBe(true);
    });

    it("stop at a request the provider rejected, which every member would reject", async () => {
        const { deps: walk, asked } = deps({ openai: refused(400) }, ["openai", "openrouter"]);
        const answer = await embedWithFailover("u1", access, "text-embedding-3-small", ["a"], undefined, new AbortController().signal, walk);
        expect(answer).toMatchObject({ kind: "failed" });
        expect(asked).toHaveLength(1);
    });

    it("say why when there is no such family or no key for it", async () => {
        const signal = new AbortController().signal;
        expect(await embedWithFailover("u1", access, "gpt-5", ["a"], undefined, signal, deps({}, ["openai"]).deps)).toEqual({ kind: "unknown_model" });
        expect(await embedWithFailover("u1", access, "mistral-embed", ["a"], undefined, signal, deps({}, ["openai"]).deps)).toEqual({ kind: "no_key" });
        expect(await embedWithFailover("u1", access, "default", ["a"], undefined, signal, deps({}, []).deps)).toEqual({ kind: "no_key" });
    });
});

describe("admission", () => {
    const caller = { userId: "u1", keyId: "k1", sessionId: null, access, profile: null, urlTokenId: null };

    it("holds each key and each URL token to its own limit, and the account on the other routes", async () => {
        expect(credentialBucket({ keyId: "k1", urlTokenId: null })).toBe("polar-api-key:k1");
        expect(credentialBucket({ keyId: null, urlTokenId: "t1" })).toBe("polar-api-token:t1");
        expect(credentialBucket({ keyId: null, urlTokenId: null })).toBeNull();
        expect(await gatewayAdmission(caller)).toBeNull();
        db.limited.add("polar-api-key:k1");
        expect(await gatewayAdmission(caller)).toMatchObject({ type: "rate_limit_error", retryAfter: 2 });
        db.limited = new Set(["polar-api:u1"]);
        expect(await gatewayAdmission(caller)).toBeNull();
        expect(await gatewayAdmission(caller, { perUser: true })).toMatchObject({ type: "rate_limit_error" });
    });

    it("refuses pictures and speech an organization turned off", async () => {
        const off = { ...caller, access: { company: { ...UNRESTRICTED, features: ["chat" as const] } } };
        const refused = { type: "permission_error" };
        expect(await gatewayAdmission(off as never, { feature: "media" })).toMatchObject(refused);
        expect(await gatewayAdmission(off as never, { feature: "voice" })).toMatchObject(refused);
        expect(await gatewayAdmission(off as never)).toBeNull();
    });

    it("pins the model and puts the prompt first, with nothing for a caller without a profile", () => {
        const profile = { id: "p", name: "P", systemPrompt: " Rules ", model: "a/b", monthlyTokens: null, monthlyRequests: null, monthlyUsd: null };
        expect(profileModel({ profile }, "asked")).toBe("a/b");
        expect(profileModel({ profile: null }, "asked")).toBe("asked");
        expect(withProfilePrompt(profile, [{ role: "user", content: "hi" }])).toEqual([
            { role: "system", content: "Rules" },
            { role: "user", content: "hi" }
        ]);
        expect(withProfilePrompt(null, [{ role: "user", content: "hi" }])).toEqual([{ role: "user", content: "hi" }]);
    });
});

describe("the usage report", () => {
    it("answers month, resetsAt, totals, providers and keys with their profile's ceilings", async () => {
        const now = new Date("2026-11-30T10:00:00Z");
        const report = await gatewayUsageReport("u1", { apiKeyId: "k1", urlTokenId: null }, now);
        expect(report).toMatchObject({
            object: "usage",
            month: "2026-11",
            resetsAt: "2026-12-01T00:00:00.000Z",
            requests: 7,
            cachedRequests: 2,
            tokens: { input: 100, output: 50, total: 150 },
            byProvider: [{ provider: "openai", requests: 7, tokens: { total: 150 } }]
        });
        expect(report.byKey[0]).toEqual({
            id: "k1",
            kind: "api_key",
            name: "CI",
            prefix: "plk_a",
            current: true,
            profile: { id: "p1", name: "Support" },
            requests: 7,
            cachedRequests: 2,
            tokens: { input: 100, output: 50, total: 150 },
            costUsd: 1.25,
            caps: { monthlyTokens: 1000, monthlyRequests: 10, monthlyUsd: 5 },
            // The ceiling is the profile's: what is left counts its whole spend.
            remaining: { tokens: 700, requests: 1, usd: 1.1 }
        });
    });

    it("shows a credential bound to a profile only that profile's spend and credentials", async () => {
        await gatewayUsageReport("u1", { apiKeyId: "k1", urlTokenId: null, profileId: "p1" }, new Date("2026-11-30T10:00:00Z"));
        // Totals, providers and the list of keys: every read of the month is the profile's own.
        const monthReads = db.calls.filter(
            (call) => ["aggregate", "count", "groupBy"].includes(call.model) && (call.args.by as string[] | undefined)?.[0] !== "profileId"
        );
        expect(monthReads.length).toBeGreaterThanOrEqual(5);
        for (const call of monthReads) expect((call.args.where as Record<string, unknown>).profileId, call.model).toBe("p1");
        // A credential of the owner's own, bound to nothing, still sees the whole month.
        db.calls = [];
        await gatewayUsageReport("u1", { apiKeyId: "k1", urlTokenId: null, profileId: null }, new Date("2026-11-30T10:00:00Z"));
        for (const call of db.calls.filter((entry) => entry.model === "aggregate"))
            expect((call.args.where as Record<string, unknown>).profileId).toBeUndefined();
    });

    it("reads only the caller's own rows, within the month, each list bounded", async () => {
        await gatewayUsageReport("u1", { apiKeyId: null, urlTokenId: null }, new Date("2026-11-30T10:00:00Z"));
        for (const call of db.calls) {
            const where = call.args.where as Record<string, unknown>;
            expect(where.userId, call.model).toBe("u1");
        }
        for (const call of db.calls.filter((entry) => entry.model === "groupBy" && (entry.args.by as string[])[0] !== "profileId")) {
            expect(call.args.take).toBeLessThanOrEqual(200);
        }
        expect(monthOf(new Date("2026-01-05T00:00:00Z"))).toBe("2026-01");
        expect(nextMonthStart(new Date("2026-12-31T23:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    });
});

describe("the client setups", () => {
    const bases = gatewayBases("https://polaris.example/api/");

    it("point each client at its own base and never carry a key", () => {
        expect(bases).toEqual({
            openai: "https://polaris.example/api/polar/v1",
            anthropic: "https://polaris.example/api/polar",
            gemini: "https://polaris.example/api/polar",
            ollama: "https://polaris.example/api/polar/ollama"
        });
        const snippets = gatewaySnippets(bases, "openrouter/qwen/qwen3-coder");
        expect(snippets.map((snippet) => snippet.id)).toEqual([...SNIPPET_IDS]);
        for (const snippet of snippets) {
            expect(snippet.code).toContain("POLAR_API_KEY");
            expect(snippet.code).not.toMatch(/plk_|plt_/);
        }
        expect(snippets.find((snippet) => snippet.id === "geminiCli")!.code).toContain("openrouter~qwen~qwen3-coder");
    });

    it("have their words in both languages", () => {
        for (const locale of ["en-US", "es-ES"] as const) {
            const t = translatorFor(locale, "polar");
            for (const id of SNIPPET_IDS) {
                expect(t.has(`gatewayApi.snippets.clients.${id}`), `${locale} ${id}`).toBe(true);
                expect(t.has(`gatewayApi.snippets.hints.${id}`), `${locale} ${id}`).toBe(true);
            }
            for (const mode of ["off", "loopback", "key"]) {
                expect(t.has(`gatewayApi.admin.ollamaModes.${mode}`)).toBe(true);
                expect(t.has(`gatewayApi.ollamaMode.${mode}`)).toBe(true);
            }
            for (const code of ["not_found", "too_many", "invalid", "noAccess", "viewingAs", "rateLimited", "adminOnly"]) {
                expect(t.has(`gatewayApi.errors.${code}`)).toBe(true);
            }
        }
    });
});

describe("provider health", () => {
    it("counts ready, cooling and switched-off keys, and when the first cooling one is back", () => {
        const now = Date.parse("2026-11-30T10:00:00Z");
        const key = (provider: string, extra: Record<string, unknown>) =>
            ({ provider, enabled: true, expiresAt: null, coolingUntil: null, coolingReason: null, ...extra }) as never;
        const health = providerHealth(
            [
                key("openai", {}),
                key("openai", { coolingUntil: "2026-11-30T11:00:00Z", coolingReason: "rate" }),
                key("groq", { coolingUntil: "2026-11-30T10:30:00Z", coolingReason: "credit" }),
                key("groq", { coolingUntil: "2026-11-30T10:10:00Z", coolingReason: "rate" }),
                key("groq", { enabled: false })
            ],
            now
        );
        expect(health).toEqual([
            { provider: "groq", keys: 3, ready: 0, cooling: 2, off: 1, readyAt: "2026-11-30T10:10:00Z", reasons: ["credit", "rate"] },
            { provider: "openai", keys: 2, ready: 1, cooling: 1, off: 0, readyAt: null, reasons: ["rate"] }
        ]);
    });
});
