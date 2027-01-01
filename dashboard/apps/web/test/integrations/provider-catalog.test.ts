/**
 * The provider catalog as data: seeding is idempotent, an index download is
 * validated before anything is stored, an operator's own provider is checked
 * against everything already claimed, and the picker is paged in the database.
 * The store is an in-memory stand-in for the one table these functions touch.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Stored = Record<string, unknown> & { slug: string };
const table = new Map<string, Stored>();
const writes: string[] = [];

function matches(row: Stored, where: any): boolean {
    if (!where) return true;
    if (where.AND) return where.AND.every((part: any) => matches(row, part));
    if (where.OR) return where.OR.some((part: any) => matches(row, part));
    return Object.entries(where).every(([key, cond]: [string, any]) => {
        const value = row[key];
        if (cond && typeof cond === "object") {
            if ("in" in cond) return cond.in.includes(value);
            if ("notIn" in cond) return !cond.notIn.includes(value);
            if ("gt" in cond) return (value as any) > cond.gt;
            if ("not" in cond) return cond.not === null ? value != null : value !== cond.not;
            if ("contains" in cond) return String(value).includes(cond.contains);
        }
        return value === cond;
    });
}

const modelProviderEntry = {
    findMany: async ({ where, skip = 0, take = Infinity, orderBy }: any) => {
        let rows = [...table.values()].filter((row) => matches(row, where));
        if (orderBy) {
            // Code-point order, which is what `gt` compares by below: the same
            // order on both sides, as the database's collation is for both.
            const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
            rows = rows.sort(
                (a: any, b: any) =>
                    a.rank - b.rank || cmp(String(a.name), String(b.name)) || cmp(a.slug, b.slug)
            );
        }
        return rows.slice(skip, skip + take);
    },
    upsert: ({ where, create, update }: any) => {
        writes.push(where.slug);
        table.set(where.slug, { ...(table.get(where.slug) ?? create), ...update });
        return Promise.resolve();
    },
    create: async ({ data }: any) => table.set(data.slug, data),
    updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of [...table.values()]) {
            if (matches(row, where)) {
                table.set(row.slug, { ...row, ...data });
                count += 1;
            }
        }
        return { count };
    },
    deleteMany: async ({ where }: any) => {
        let count = 0;
        for (const row of [...table.values()]) {
            if (matches(row, where)) {
                table.delete(row.slug);
                count += 1;
            }
        }
        return { count };
    }
};

vi.mock("@polaris/db", () => ({
    prisma: {
        modelProviderEntry,
        modelProviderIndexState: { upsert: async () => undefined, findUnique: async () => null },
        $transaction: async (ops: unknown[]) => Promise.all(ops)
    }
}));

const catalog = await import("../../src/lib/integrations/provider-catalog");
const snapshot = await import("../../src/lib/integrations/provider-catalog-snapshot");
const { MODEL_PROVIDER_SEEDS } = await import("../../src/lib/integrations/model-providers");
const { providerForModel, modelProviders } = await import("../../src/lib/agents/agent-providers");
const { providerIsCheckable } = await import("../../src/lib/agents/provider-key-check");
const { opencodeModelConfig } = await import("../../src/lib/agents/opencode-model");

beforeEach(() => {
    table.clear();
    writes.length = 0;
});

describe("seeding the catalog", () => {
    it("writes every seed once, and nothing on the next boot", async () => {
        const first = await catalog.seedProviderCatalog();
        expect(first.written).toBeGreaterThan(MODEL_PROVIDER_SEEDS.length);
        writes.length = 0;
        const second = await catalog.seedProviderCatalog();
        expect(second.written).toBe(0);
        expect(writes).toEqual([]);
    });

    it("reads the store back into what the runs use", async () => {
        await catalog.seedProviderCatalog();
        expect(await catalog.loadProviderCatalog()).toBe(MODEL_PROVIDER_SEEDS.length);
        expect(providerForModel("coarena/claude-sonnet-5-5")?.envVar).toBe("COARENA_API_KEY");
    });
});

describe("the public index", () => {
    const taken = { slugs: new Set(["mistral"]), envVars: new Set(["MISTRAL_API_KEY"]) };
    const model = { id: "m-1", name: "M 1", tool_call: true, limit: { context: 1000 }, release_date: "2026-01-01" };

    it("keeps a single-credential provider with a model an agent can run", () => {
        const rows = catalog.parseProviderIndex(
            {
                newco: {
                    id: "newco",
                    name: "NewCo",
                    env: ["NEWCO_API_KEY"],
                    npm: "@ai-sdk/openai-compatible",
                    api: "https://api.newco.example/v1/",
                    doc: "https://newco.example/docs",
                    models: { "m-0": { ...model, id: "m-0", release_date: "2025-01-01" }, "m-1": model }
                }
            },
            taken
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            slug: "newco",
            kind: "listed",
            envVar: "NEWCO_API_KEY",
            baseUrl: "https://api.newco.example/v1",
            wire: "openai",
            defaultModel: { slug: "newco/m-1" }
        });
        expect(rows[0]!.free).toBeUndefined();
    });

    it("drops what it must not offer", () => {
        const rows = catalog.parseProviderIndex(
            {
                cloud: { id: "cloud", name: "Cloud", env: ["A_KEY", "B_SECRET"], models: { m: model } },
                "github-copilot": { id: "github-copilot", name: "Copilot", env: ["GH_TOKEN"], models: { m: model } },
                mistral: { id: "mistral", name: "Mistral", env: ["OTHER_KEY"], models: { m: model } },
                clash: { id: "clash", name: "Clash", env: ["MISTRAL_API_KEY"], models: { m: model } },
                notools: { id: "notools", name: "No tools", env: ["NOTOOLS_KEY"], models: { m: { id: "m" } } },
                plain: { id: "plain", name: "Plain", env: ["PLAIN_KEY"], api: "http://insecure", models: { m: model } },
                bad: "not an object"
            },
            taken
        );
        expect(rows.map((row) => row.slug)).toEqual([]);
    });

    it("lists a plan or a region that shares its key variable with another provider", () => {
        const entry = (id: string, api?: string) => ({
            id,
            name: id,
            env: ["ACME_KEY"],
            npm: "@ai-sdk/openai-compatible",
            ...(api ? { api } : {}),
            models: { m: model }
        });
        const rows = catalog.parseProviderIndex(
            {
                acme: entry("acme", "https://api.acme.example/v1"),
                "acme-coding-plan": entry("acme-coding-plan", "https://api.acme.example/plan/v1/"),
                "9acme-cn": entry("9acme-cn", "https://api.acme.example.cn/v1"),
                "acme-again": entry("acme-again", "https://api.acme.example/v1/"),
                "acme-nowhere": entry("acme-nowhere"),
                "acme-known": entry("acme-known", "https://known.example/v1")
            },
            { ...taken, baseUrls: new Set(["https://known.example/v1"]) }
        );
        expect(rows.map((row) => [row.slug, row.envVar, row.baseUrl])).toEqual([
            ["acme", "ACME_KEY", "https://api.acme.example/v1"],
            ["acme-coding-plan", "ACME_CODING_PLAN_API_KEY", "https://api.acme.example/plan/v1"],
            ["9acme-cn", "AI_9ACME_CN_API_KEY", "https://api.acme.example.cn/v1"]
        ]);
    });

    it("stores nothing from a download that carried nothing usable", async () => {
        const result = await catalog.storeProviderIndex({ junk: { id: 1 } }, null);
        expect(result.ok).toBe(false);
        expect(table.size).toBe(0);
    });

    it("never removes an index row the next download leaves out", async () => {
        const entry = (id: string) => ({ id, name: id, env: [`${id.toUpperCase()}_KEY`], models: { m: model } });
        await catalog.storeProviderIndex({ alpha: entry("alpha"), beta: entry("beta") }, "etag-1");
        await catalog.storeProviderIndex({ alpha: entry("alpha") }, "etag-2");
        expect([...table.keys()].sort()).toEqual(["alpha", "beta"]);
        // Kept, but retired: its keys still run, nobody new is offered it.
        expect(table.get("beta")).toMatchObject({ status: "deprecated", statusReason: "unlisted" });
        expect(table.get("alpha")).toMatchObject({ status: "active" });
        // And it comes back the day the index lists it again.
        await catalog.storeProviderIndex({ alpha: entry("alpha"), beta: entry("beta") }, "etag-3");
        expect(table.get("beta")).toMatchObject({ status: "active", statusReason: null });
    });
});

describe("an operator's own provider", () => {
    const input = {
        name: "Acme AI",
        baseUrl: "https://llm.acme.example/v1",
        wire: "openai" as const,
        envVar: "acme_api_key",
        defaultModel: "acme-large"
    };

    it("is stored outside the index with its endpoint", async () => {
        const result = await catalog.addCustomProvider(input, "00000000-0000-7000-8000-000000000000");
        expect(result).toEqual({ ok: true, slug: "acme-ai" });
        expect(table.get("acme-ai")).toMatchObject({
            source: "custom",
            envVar: "ACME_API_KEY",
            outsideIndex: true,
            defaultModelSlug: "acme-ai/acme-large"
        });
        expect(modelProviders().some((provider) => provider.slug === "acme-ai")).toBe(true);
        expect(await catalog.removeCustomProvider("acme-ai")).toBe(true);
    });

    it("refuses a slug or a variable somebody already has, and an address that may not be one", async () => {
        expect(await catalog.addCustomProvider({ ...input, name: "Mistral" }, "x")).toEqual({ ok: false, reason: "taken" });
        expect(await catalog.addCustomProvider({ ...input, envVar: "OPENAI_API_KEY" }, "x")).toEqual({ ok: false, reason: "envTaken" });
        for (const baseUrl of ["http://llm.acme.example", "https://169.254.169.254/v1", "http://metadata.google.internal/v1", "https://u:p@10.0.0.2/v1"]) {
            expect(await catalog.addCustomProvider({ ...input, baseUrl }, "x")).toEqual({ ok: false, reason: "invalid" });
        }
        expect(await catalog.addCustomProvider({ ...input, envVar: "POLARIS_SECRET" }, "x")).toEqual({ ok: false, reason: "invalid" });
    });

    it("may be a model server on the local network", async () => {
        const result = await catalog.addCustomProvider({ ...input, baseUrl: "http://10.0.0.2:8000/v1" }, "x");
        expect(result).toEqual({ ok: true, slug: "acme-ai" });
        expect(await catalog.removeCustomProvider("acme-ai")).toBe(true);
    });

    it("is never removed when it came from code", async () => {
        await catalog.seedProviderCatalog();
        expect(await catalog.removeCustomProvider("coarena")).toBe(false);
        expect(table.has("coarena")).toBe(true);
    });
});

describe("the picker", () => {
    it("pages through the store, searched and filtered there", async () => {
        await catalog.seedProviderCatalog();
        const first = await catalog.searchProviderCatalog({ take: 10 });
        expect(first.hits).toHaveLength(10);
        expect(first.next).toEqual(expect.any(String));
        // The hand-written providers come first.
        expect(first.hits[0]!.source).toBe("builtin");
        const second = await catalog.searchProviderCatalog({ take: 10, cursor: first.next! });
        expect(second.hits.map((hit) => hit.slug)).not.toContain(first.hits[0]!.slug);

        const found = await catalog.searchProviderCatalog({ query: "Coarena" });
        expect(found.hits.map((hit) => hit.slug)).toEqual(["coarena"]);
        expect(found.next).toBeNull();

        // Typed as its site, or with the punctuation dropped, it is still found.
        for (const query of ["venice.ai", "https://venice.ai/", "veniceai", "Venice AI"]) {
            const hits = await catalog.searchProviderCatalog({ query });
            expect(hits.hits.map((hit) => hit.slug), query).toContain("venice");
        }

        const free = await catalog.searchProviderCatalog({ free: "free", take: 50 });
        expect(free.hits.length).toBeGreaterThan(0);
        expect(free.hits.every((hit) => hit.freeTier?.kind === "free")).toBe(true);
    });

    it("refuses a page size past its bound", () => {
        expect(() => catalog.providerSearchSchema.parse({ take: 5000 })).toThrow();
    });
});

describe("Coarena", () => {
    const coarena = MODEL_PROVIDER_SEEDS.find((seed) => seed.slug === "coarena")!;

    it("is reached by its endpoint, since the public index does not carry it", () => {
        expect(coarena).toMatchObject({
            outsideIndex: true,
            baseUrl: "https://coarena.ai/api/v1",
            wire: "openai",
            anthropicBaseUrl: "https://coarena.ai/api",
            envVar: "COARENA_API_KEY",
            free: { kind: "free" }
        });
        expect(snapshot.catalogEndpoint("coarena")).toEqual({ api: "openai", baseUrl: "https://coarena.ai/api/v1" });
    });

    it("checks a key at /limits, never at the public model list", () => {
        expect(coarena.probe).toBe("https://coarena.ai/api/v1/limits");
        expect(providerIsCheckable("coarena")).toBe(true);
    });

    it("hands OpenCode its endpoint rather than a name it cannot resolve", () => {
        const config = opencodeModelConfig({
            provider: "coarena",
            model: "claude-sonnet-5-5",
            secret: "k",
            baseUrl: null,
            gatewayModel: null
        }) as any;
        expect(config.model).toBe("coarena/claude-sonnet-5-5");
        expect(config.provider.coarena).toMatchObject({
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: "https://coarena.ai/api/v1" }
        });
    });
});

describe("paging at scale", () => {
    const fill = (count: number) => {
        for (let i = 0; i < count; i += 1) {
            const slug = `p${String(i).padStart(4, "0")}`;
            // Ties on rank and name, so only the slug orders them.
            table.set(slug, { slug, name: i % 3 === 0 ? "Same" : `Provider ${i}`, kind: "listed", source: "index", rank: 200, status: "active", searchText: slug, freeKind: null, freeNote: null, logo: null, statusSince: null, statusReason: null, replacedBy: null });
        }
    };

    it("walks every row once by keyset cursor, ties included", async () => {
        fill(137);
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let pages = 0; pages < 20; pages += 1) {
            const page: Awaited<ReturnType<typeof catalog.searchProviderCatalog>> =
                await catalog.searchProviderCatalog({ take: 25, cursor });
            seen.push(...page.hits.map((hit) => hit.slug));
            cursor = page.next;
            if (!cursor) break;
        }
        expect(seen).toHaveLength(137);
        expect(new Set(seen).size).toBe(137);
    });

    it("answers nothing for a cursor that was not one it wrote", async () => {
        fill(5);
        expect(await catalog.searchProviderCatalog({ cursor: "not-a-cursor" })).toEqual({ hits: [], next: null });
        expect(catalog.decodeProviderCursor(Buffer.from('["x",1]').toString("base64url"))).toBeNull();
    });
});

describe("the lifecycle", () => {
    const retire = (slug: string, status: "deprecated" | "removed", replacedBy: string | null = null) =>
        table.set(slug, { ...table.get(slug)!, status, statusSince: "2026-12-01", statusReason: "shutdown", replacedBy });

    it("hides a retired provider from a new connection, and lists it first to whoever has a key", async () => {
        await catalog.seedProviderCatalog();
        retire("coarena", "deprecated", "numes");
        const fresh = await catalog.searchProviderCatalog({ query: "coarena" });
        expect(fresh.hits).toEqual([]);
        const holder = await catalog.searchProviderCatalog({ query: "", connected: ["coarena", "mistral"], take: 5 });
        expect(holder.hits.slice(0, 2).map((hit) => hit.slug).sort()).toEqual(["coarena", "mistral"]);
        expect(holder.hits.every((hit, index) => hit.connected === index < 2)).toBe(true);
        expect(holder.hits.find((hit) => hit.slug === "coarena")!.status).toEqual({
            state: "deprecated",
            since: "2026-12-01",
            reason: "shutdown",
            replacement: "numes"
        });
        // Not listed twice on the first page, nor again on the next.
        expect(holder.hits.filter((hit) => hit.slug === "mistral")).toHaveLength(1);
        const next = await catalog.searchProviderCatalog({ connected: ["mistral"], cursor: holder.next! });
        expect(next.hits.map((hit) => hit.slug)).not.toContain("mistral");
    });

    it("keeps a deprecated provider running, and hands a removed one to no run", async () => {
        await catalog.seedProviderCatalog();
        retire("coarena", "deprecated");
        retire("numes", "removed");
        await catalog.loadProviderCatalog();
        expect(providerForModel("coarena/claude-sonnet-5-5")?.envVar).toBe("COARENA_API_KEY");
        expect(modelProviders().some((provider) => provider.slug === "numes")).toBe(false);
        // Nor does chat reach it by its endpoint.
        expect(snapshot.catalogEndpoint("numes")).toBeNull();
        expect(snapshot.catalogEndpoint("coarena")).not.toBeNull();
        // Still readable, with why, for the keys screen.
        expect(snapshot.catalogProvider("numes")?.status).toMatchObject({ state: "removed", reason: "shutdown" });
        const { isStorableProvider } = await import("../../src/lib/agents/model-keys");
        expect(isStorableProvider("numes")).toBe(false);
        expect(isStorableProvider("coarena")).toBe(true);
    });

    it("reads an unknown stored reason as unsupported rather than failing", () => {
        expect(
            catalog.lifecycleOf({ status: "removed", statusSince: null, statusReason: "aliens", replacedBy: null })
        ).toEqual({ state: "removed", since: "", reason: "unsupported" });
        expect(catalog.lifecycleOf({ status: "active", statusSince: null, statusReason: null, replacedBy: null })).toBeUndefined();
    });
});

describe("One AI API Key", () => {
    const record = MODEL_PROVIDER_SEEDS.find((seed) => seed.slug === "oneaiapikey")!;

    it("is reached by its documented endpoints with a Bearer key", () => {
        expect(record).toMatchObject({
            name: "One AI API Key",
            kind: "gateway",
            outsideIndex: true,
            baseUrl: "https://api.oneaiapikey.com/v1",
            wire: "openai",
            anthropicBaseUrl: "https://api.oneaiapikey.com",
            envVar: "ONEAIAPIKEY_API_KEY",
            defaultModel: { slug: "oneaiapikey/gpt-6-luna:free" }
        });
        // No badge: its free models and its paid-plan rule for API keys disagree.
        expect(record.free).toBeUndefined();
        expect(snapshot.catalogEndpoint("oneaiapikey")).toEqual({ api: "openai", baseUrl: "https://api.oneaiapikey.com/v1" });
    });

    it("checks a key at its model list, which refuses a missing one", () => {
        expect(record.probe).toBe("https://api.oneaiapikey.com/v1/models");
        expect(providerIsCheckable("oneaiapikey")).toBe(true);
    });

    it("is found by name and by site, and runs in chat and Code", async () => {
        await catalog.seedProviderCatalog();
        for (const query of ["one ai", "oneaiapikey.com", "oneaiapikey"]) {
            const found = await catalog.searchProviderCatalog({ query });
            expect(found.hits.map((hit) => hit.slug), query).toContain("oneaiapikey");
        }
        expect(providerForModel("oneaiapikey/gpt-6-luna:free")?.envVar).toBe("ONEAIAPIKEY_API_KEY");
        const config = opencodeModelConfig({
            provider: "oneaiapikey",
            model: "gpt-6-luna:free",
            secret: "k",
            baseUrl: null,
            gatewayModel: null
        }) as any;
        expect(config.provider.oneaiapikey).toMatchObject({ options: { baseURL: "https://api.oneaiapikey.com/v1" } });
    });
});
