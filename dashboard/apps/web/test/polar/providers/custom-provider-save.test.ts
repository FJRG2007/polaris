/**
 * Saving a provider found by its address: one normalizer for the form and the
 * server, a found endpoint turned into a filled-in form, the row stored on the
 * wire the look found, and a key for an Anthropic-wire endpoint checked the way
 * that API is asked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const table = new Map<string, Record<string, unknown> & { slug: string }>();

vi.mock("@polaris/db", () => ({
    prisma: {
        modelProviderEntry: {
            findMany: async ({ where }: any) =>
                [...table.values()].filter((row) =>
                    typeof where?.source === "string"
                        ? row.source === where.source
                        : where?.source?.not
                          ? row.source !== where.source.not
                          : true
                ),
            upsert: async ({ where, create, update }: any) =>
                table.set(where.slug, { ...(table.get(where.slug) ?? create), ...update }),
            create: async ({ data }: any) => table.set(data.slug, data),
            updateMany: async () => ({ count: 0 }),
            deleteMany: async () => ({ count: 0 })
        },
        modelProviderIndexState: { upsert: async () => undefined, findUnique: async () => null },
        agentModel: {
            deleteMany: async () => ({ count: 0 }),
            createMany: async () => ({ count: 0 })
        },
        $transaction: async (ops: unknown[]) => Promise.all(ops)
    }
}));
// The models read after a save are someone else's server: not asked here.
vi.mock("@/lib/agents/endpoint-models", () => ({
    refreshEndpointModels: async () => 0,
    forgetEndpointModels: async () => undefined
}));

const catalog = await import("@/lib/integrations/provider-catalog");
const schema = await import("@/lib/integrations/custom-provider-schema");
const { providerIsCheckable } = await import("@/lib/agents/provider-key-check");
const { providerFormErrors: formErrors, EMPTY_PROVIDER_FORM } = schema;

beforeEach(() => table.clear());

describe("normalizeProviderUrl", () => {
    it.each([
        ["  api.acme.example  ", "https://api.acme.example"],
        ["https://API.Acme.example/v1/", "https://api.acme.example/v1"],
        ["https://api.acme.example/v1/chat/completions?x=1#top", "https://api.acme.example/v1"],
        ["https://api.acme.example/v1/models", "https://api.acme.example/v1"],
        ["https://api.acme.example/v1/messages", "https://api.acme.example/v1"],
        ["https://ollama.acme.example/api/tags", "https://ollama.acme.example"],
        ["https://gen.acme.example/v1beta/openai/", "https://gen.acme.example/v1beta/openai"],
        ["http://api.acme.example/v1", "http://api.acme.example/v1"],
        ["192.168.1.20:8000/v1/models", "http://192.168.1.20:8000/v1"],
        ["https://llm.internal/v1", "https://llm.internal/v1"],
        ["", ""]
    ])("%s -> %s", (typed, stored) => {
        expect(schema.normalizeProviderUrl(typed)).toBe(stored);
    });

    it("takes a model server on the local network, with or without a certificate", () => {
        for (const baseUrl of [
            "localhost:11434",
            "http://10.1.2.3:8000/v1",
            "https://172.16.0.9/v1",
            "100.64.0.7:4000",
            "litellm:4000",
            "https://router.lan"
        ])
            expect(schema.providerDiscoverySchema.safeParse({ baseUrl }).success).toBe(true);
    });

    it("refuses plain http on the internet, logins in the address and a cloud's own metadata", () => {
        for (const baseUrl of [
            "http://api.acme.example",
            "http://8.8.8.8/v1",
            "http://172.32.0.1/v1",
            "http://169.254.169.254/latest",
            "http://metadata.google.internal/v1",
            "http://someone:word@10.1.2.3/v1",
            "ftp://10.1.2.3/v1"
        ])
            expect(schema.providerDiscoverySchema.safeParse({ baseUrl }).success).toBe(false);
        expect(
            schema.providerDiscoverySchema.parse({ baseUrl: "api.acme.example/v1/models" }).baseUrl
        ).toBe("https://api.acme.example/v1");
    });
});

describe("prefillFromDiscovery", () => {
    it("fills the form from what was found, keeping what was typed", () => {
        const form = schema.prefillFromDiscovery(
            {
                state: "found",
                baseUrl: "https://api.acme.example/v1",
                wire: "anthropic",
                modelsUrl: "https://api.acme.example/v1/models",
                models: ["acme-large", "acme-small"]
            },
            "https://api.acme.example",
            { ...EMPTY_PROVIDER_FORM, docsUrl: "https://docs.acme.example" }
        );
        expect(form).toEqual({
            ...EMPTY_PROVIDER_FORM,
            name: "Acme",
            envVar: "ACME_API_KEY",
            baseUrl: "https://api.acme.example/v1",
            wire: "anthropic",
            probe: "https://api.acme.example/v1/models",
            defaultModel: "acme-large",
            docsUrl: "https://docs.acme.example"
        });
        expect(formErrors(form)).toEqual({});
    });

    it("leaves the rest to be typed when nothing was found", () => {
        const form = schema.prefillFromDiscovery(
            { state: "unknown" },
            "https://llm.acme.example",
            EMPTY_PROVIDER_FORM
        );
        expect(form).toMatchObject({
            name: "Acme",
            baseUrl: "https://llm.acme.example",
            defaultModel: ""
        });
        expect(formErrors(form)).toEqual({ defaultModel: "model" });
    });

    it("marks a slug typed by hand that the server would refuse", () => {
        const form = {
            ...EMPTY_PROVIDER_FORM,
            name: "Acme",
            baseUrl: "https://a.acme.example",
            envVar: "ACME_KEY",
            defaultModel: "m"
        };
        expect(formErrors({ ...form, slug: "Bad Slug!" })).toEqual({ slug: "slug" });
        expect(formErrors({ ...form, slug: "acme-two" })).toEqual({});
    });
});

describe("saving a found provider", () => {
    const found = {
        name: "Acme",
        slug: "acme-claude",
        baseUrl: "api.acme.example/v1/messages",
        wire: "anthropic" as const,
        envVar: "ACME_CLAUDE_KEY",
        defaultModel: "acme-large",
        probe: "https://api.acme.example/v1/models",
        docsUrl: ""
    };

    it("stores it under the slug typed, at the normalized address, on the wire found", async () => {
        const result = await catalog.addCustomProvider(
            found,
            "00000000-0000-7000-8000-000000000000"
        );
        expect(result).toEqual({ ok: true, slug: "acme-claude" });
        expect(table.get("acme-claude")).toMatchObject({
            source: "custom",
            baseUrl: "https://api.acme.example/v1",
            wire: "anthropic",
            probe: "https://api.acme.example/v1/models",
            envVar: "ACME_CLAUDE_KEY",
            defaultModelSlug: "acme-claude/acme-large",
            outsideIndex: true
        });
        // A key for it can be checked before it is stored.
        expect(providerIsCheckable("acme-claude")).toBe(true);
    });

    it("still takes the name's slug when none is typed, and refuses one already claimed", async () => {
        expect(
            await catalog.addCustomProvider({ ...found, slug: "", envVar: "ACME_PLAIN_KEY" }, "x")
        ).toEqual({ ok: true, slug: "acme" });
        expect(
            await catalog.addCustomProvider({ ...found, slug: "openai", envVar: "OTHER_KEY" }, "x")
        ).toEqual({
            ok: false,
            reason: "taken"
        });
    });
});
