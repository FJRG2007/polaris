/**
 * The import, export and strategy actions behind both key screens: every
 * read and write names the scope's owner, a preview never sends a key back,
 * an import is capped and rate limited and goes through the same add a
 * pasted key does, and an export with the keys in it needs a fresh proof, is
 * rate limited tighter and is audited without the keys.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    limited: new Set<string>(),
    granted: false,
    audits: [] as Array<Record<string, unknown>>,
    added: [] as Array<{ owner: unknown; input: Record<string, unknown> }>,
    addAnswer: {} as { error?: string; warning?: string },
    stored: new Set<number>(),
    revealedFor: [] as unknown[],
    listedFor: [] as unknown[],
    strategies: [] as unknown[]
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: vi.fn(async (entry: Record<string, unknown>) => void state.audits.push(entry))
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: vi.fn(async (key: string) => ({
        ok: ![...state.limited].some((prefix) => key.startsWith(prefix)),
        retryAfterMs: 1000
    }))
}));
vi.mock("@/lib/i18n/reader-words", async () => {
    const { translatorFor } = await import("@/lib/i18n/translate");
    return { readerWords: async (namespace: "polar") => translatorFor("en-US", namespace) };
});
vi.mock("@/lib/step-up-grant", () => ({ stepUpGranted: vi.fn(async () => state.granted) }));
vi.mock("@/lib/agents/agent-providers", () => ({
    modelProviders: () => [
        { slug: "groq", envVar: "GROQ_API_KEY" },
        { slug: "openrouter", envVar: "OPENROUTER_API_KEY" }
    ]
}));
vi.mock("@/lib/agents/model-key-providers", () => ({
    modelProviderName: (slug: string) => slug.toUpperCase()
}));
vi.mock("@/lib/agents/provider-key-check", () => ({ providerIsCheckable: () => true }));
vi.mock("@/lib/integrations/provider-catalog", () => ({
    ensureProviderCatalog: async () => undefined
}));
vi.mock("@/lib/agents/model-key-actions", () => ({
    addKey: vi.fn(async (scope: { owner: unknown }, input: Record<string, unknown>) => {
        state.added.push({ owner: scope.owner, input });
        return state.addAnswer;
    })
}));
vi.mock("@/lib/agents/key-strategy", () => ({
    setKeyStrategy: vi.fn(async (...args: unknown[]) => void state.strategies.push(args))
}));
vi.mock("@/lib/agents/model-keys", () => ({
    isStorableProvider: (slug: string) => slug === "groq" || slug === "openrouter",
    storedSecretIndexes: vi.fn(async () => state.stored),
    modelKeyNames: vi.fn(async () => new Set<string>()),
    revealModelKeys: vi.fn(async (owner: unknown, take: number) => {
        state.revealedFor.push([owner, take]);
        return [
            {
                id: "k1",
                provider: "groq",
                name: "work",
                secret: "gsk_the_real_secret_1",
                limits: { requestsPerDay: 5 },
                config: {}
            }
        ];
    }),
    listModelKeys: vi.fn(async (owner: unknown) => {
        state.listedFor.push(owner);
        return [
            {
                id: "k1",
                provider: "groq",
                name: "work",
                keyHint: "gsk_...ret_1",
                limits: { requestsPerDay: 5 }
            }
        ];
    })
}));

const actions = await import("@/lib/agents/key-transfer-actions");

const scope = {
    owner: "user-1",
    actorId: "user-1",
    path: "/polar/settings/providers",
    audit: "account" as const,
    sessionId: "s1"
};
const PASTE =
    "GROQ_API_KEY=gsk_first_key_123\nOPENROUTER_API_KEY=sk-or-second-456\nUNKNOWN_THING=whatever-value";

beforeEach(() => {
    state.limited.clear();
    state.granted = false;
    state.audits = [];
    state.added = [];
    state.addAnswer = {};
    state.stored = new Set();
    state.revealedFor = [];
    state.listedFor = [];
    state.strategies = [];
});

describe("the import preview", () => {
    it("lists what was found with masked keys only", async () => {
        const preview = await actions.previewImport(scope, { text: PASTE });
        expect(preview.rows?.map((row) => [row.variable, row.provider, row.duplicate])).toEqual([
            ["GROQ_API_KEY", "groq", null],
            ["OPENROUTER_API_KEY", "openrouter", null],
            ["UNKNOWN_THING", null, null]
        ]);
        expect(JSON.stringify(preview)).not.toContain("gsk_first_key_123");
        expect(preview.rows?.[0]?.hint).toMatch(/\.\.\./);
    });

    it("flags a key already stored for this owner", async () => {
        state.stored = new Set([1]);
        const preview = await actions.previewImport(scope, { text: PASTE });
        expect(preview.rows?.[1]?.duplicate).toBe("stored");
    });

    it("refuses a paste past the limit, and slows down a flood", async () => {
        expect(
            (await actions.previewImport(scope, { text: "x".repeat(70_000) })).error
        ).toBeTruthy();
        state.limited.add("model-key-import-preview:");
        expect((await actions.previewImport(scope, { text: PASTE })).error).toContain("Too many");
    });
});

describe("importing", () => {
    it("stores the picked keys through the ordinary add, for this owner, and audits the count", async () => {
        state.addAnswer = {};
        const result = await actions.importKeys(scope, { text: PASTE, picks: [0, 2] });
        expect(state.added).toEqual([
            {
                owner: "user-1",
                input: { provider: "groq", name: "groq", secret: "gsk_first_key_123" }
            }
        ]);
        expect(result.outcomes).toEqual([
            { index: 0, state: "added" },
            { index: 2, state: "unknown", message: expect.any(String) }
        ]);
        expect(state.audits[0]).toMatchObject({
            action: "account.ai-key.imported",
            metadata: { picked: 2, added: 1 }
        });
        expect(JSON.stringify(state.audits)).not.toContain("gsk_first");
    });

    it("skips duplicates without asking the provider, and reports a refusal", async () => {
        state.stored = new Set([0]);
        state.addAnswer = { error: "The provider did not accept that key." };
        const result = await actions.importKeys(scope, { text: PASTE, picks: [0, 1] });
        expect(result.outcomes?.map((outcome) => outcome.state)).toEqual(["duplicate", "refused"]);
        expect(state.added).toHaveLength(1);
    });

    it("refuses too many picks or none, and is rate limited", async () => {
        expect((await actions.importKeys(scope, { text: PASTE, picks: [] })).error).toBeTruthy();
        expect(
            (
                await actions.importKeys(scope, {
                    text: PASTE,
                    picks: Array.from({ length: 101 }, (_, i) => i)
                })
            ).error
        ).toBeTruthy();
        state.limited.add("model-key-import:");
        expect((await actions.importKeys(scope, { text: PASTE, picks: [0] })).error).toContain(
            "Too many"
        );
        expect(state.added).toEqual([]);
    });
});

describe("exporting", () => {
    it("writes names and hints without a proof, never the keys", async () => {
        const result = await actions.exportKeys(scope, { format: "json", secrets: false });
        expect(state.listedFor).toEqual(["user-1"]);
        expect(state.revealedFor).toEqual([]);
        expect(result.file?.text).toContain("gsk_...ret_1");
        expect(result.file?.text).not.toContain("gsk_the_real_secret_1");
        expect(state.audits[0]).toMatchObject({
            action: "account.ai-key.exported",
            metadata: { secrets: false, count: 1 }
        });
    });

    it("asks for a fresh proof before writing the keys", async () => {
        const refused = await actions.exportKeys(scope, { format: "env", secrets: true });
        expect(refused).toMatchObject({ stepUp: true });
        expect(state.revealedFor).toEqual([]);
        // No session, no proof possible.
        state.granted = true;
        expect(
            await actions.exportKeys(
                { ...scope, sessionId: undefined },
                { format: "env", secrets: true }
            )
        ).toMatchObject({ stepUp: true });
    });

    it("writes the owner's keys once proved, and audits without them", async () => {
        state.granted = true;
        const result = await actions.exportKeys(scope, { format: "env", secrets: true });
        expect(state.revealedFor).toEqual([["user-1", actions.EXPORT_KEYS_MOST]]);
        expect(result.file?.text).toContain("GROQ_API_KEY=gsk_the_real_secret_1");
        expect(JSON.stringify(state.audits)).not.toContain("gsk_the_real_secret_1");
    });

    it("rate limits an export with the keys on its own, tighter limit", async () => {
        state.granted = true;
        state.limited.add("model-key-export-secrets:");
        expect((await actions.exportKeys(scope, { format: "csv", secrets: true })).error).toContain(
            "Too many"
        );
        expect(state.revealedFor).toEqual([]);
        expect(
            (await actions.exportKeys(scope, { format: "csv", secrets: false })).file
        ).toBeDefined();
    });

    it("refuses a format it does not write", async () => {
        expect(
            (await actions.exportKeys(scope, { format: "xml", secrets: false })).error
        ).toBeTruthy();
    });
});

describe("choosing a strategy", () => {
    it("writes the owner's own row and audits it", async () => {
        expect(
            await actions.chooseStrategy(scope, { provider: "groq", strategy: "round_robin" })
        ).toEqual({});
        expect(state.strategies).toEqual([["user-1", "groq", "round_robin"]]);
        expect(state.audits[0]).toMatchObject({
            action: "account.ai-key.strategy",
            targetId: "groq"
        });
    });

    it("audits an organization's choice with the organization, an account's without one", async () => {
        const orgId = "0190a000-0000-7000-8000-00000000000a";
        await actions.chooseStrategy(
            { ...scope, owner: { orgId }, audit: "org" },
            { provider: "groq", strategy: "round_robin" }
        );
        await actions.chooseStrategy(scope, { provider: "groq", strategy: "round_robin" });
        expect(state.audits[0]).toMatchObject({ action: "org.ai-key.strategy", orgId });
        expect(state.audits[1]).not.toHaveProperty("orgId");
    });

    it("refuses an unknown provider or strategy, and is rate limited", async () => {
        expect(
            (await actions.chooseStrategy(scope, { provider: "nope", strategy: "round_robin" }))
                .error
        ).toBeTruthy();
        expect(
            (await actions.chooseStrategy(scope, { provider: "groq", strategy: "random" })).error
        ).toBeTruthy();
        state.limited.add("model-key-strategy:");
        expect(
            (await actions.chooseStrategy(scope, { provider: "groq", strategy: "least_used" }))
                .error
        ).toContain("Too many");
        expect(state.strategies).toEqual([]);
    });
});
