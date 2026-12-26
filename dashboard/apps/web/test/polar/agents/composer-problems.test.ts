/**
 * Code's composer never turns a failed read into a silent empty list: each
 * failing source is kept with its reason for the screen and logged on the
 * server, and the rest of the composer is still built.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    native: "ok" as "ok" | "throws",
    catalogue: "ok" as "ok" | "throws",
    planThrows: false,
    plan: { models: [] as { id: string; name: string; provider: string }[], problem: null as string | null }
}));

vi.mock("@/lib/polar/agents/store", () => ({ listAgents: async () => [] }));
vi.mock("@/lib/polar/agents/defaults", () => ({
    agentDefaultsFor: async () => new Map(),
    blankWork: (engine: string) => ({ engine, models: [], modelPolicy: "preferred" })
}));
vi.mock("@/lib/agents/model-catalog", () => ({ latestCatalogModels: async () => [] }));
vi.mock("@/lib/agents/native-models-service", () => ({
    nativeModelsFor: async () => {
        if (state.native === "throws") throw new Error("database away");
        return new Map();
    }
}));
vi.mock("@/lib/polar/models", () => ({
    polarCatalogue: async () => {
        if (state.catalogue === "throws") throw new Error("keys away");
        return [];
    }
}));
vi.mock("@/lib/agents/plan-models", () => ({
    chatgptPlanAccountListings: async () => {
        if (state.planThrows) throw new Error("accounts away");
        return [{ account: { id: "plan-1", name: "Work", planType: "team", label: "ChatGPT Team - Work" }, ...state.plan }];
    }
}));

const { codeComposerFor } = await import("@/lib/polar/agents/composer-agents");

const CODEX = [
    {
        key: "codex",
        cli: "codex",
        label: "Codex",
        vendor: "OpenAI",
        docs: "",
        readiness: "ready" as const,
        accountId: null,
        account: "ChatGPT plan",
        mine: true,
        machine: false,
        apiKey: false,
        missing: []
    }
];

beforeEach(() => {
    state.native = "ok";
    state.catalogue = "ok";
    state.plan = { models: [], problem: null };
    state.planThrows = false;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("codeComposerFor", () => {
    it("has no problems when every source answers", async () => {
        const composer = await codeComposerFor("user-1", CODEX as never);
        expect(composer.problems).toEqual([]);
    });

    it("says the ChatGPT plan could not be read instead of dropping it", async () => {
        state.planThrows = true;
        const composer = await codeComposerFor("user-1", CODEX as never);
        expect(composer.problems).toEqual([{ source: "chatgpt-plan", reason: "failed" }]);
    });

    it("names the ChatGPT plan's reason", async () => {
        state.plan = { models: [], problem: "expired" };
        const composer = await codeComposerFor("user-1", CODEX as never);
        expect(composer.problems).toEqual([{ source: "chatgpt-plan", reason: "expired", account: "ChatGPT Team - Work", accountId: "plan-1" }]);
    });

    it("keeps a failed read as a problem, logged, and still builds the composer", async () => {
        state.native = "throws";
        state.catalogue = "throws";
        const composer = await codeComposerFor("user-1", CODEX as never);
        expect(composer.problems).toEqual(
            expect.arrayContaining([
                { source: "agent-models", reason: "failed" },
                { source: "provider-keys", reason: "failed" }
            ])
        );
        expect(Array.isArray(composer.sources)).toBe(true);
        expect(console.error).toHaveBeenCalled();
    });

    it("uses the plan's models for Codex until a session reports its own", async () => {
        state.plan = { models: [{ id: "gpt-plan", name: "GPT Plan", provider: "openai" }], problem: null };
        const composer = await codeComposerFor("user-1", CODEX as never);
        const codex = composer.sources.find((source) => source.engines[0] === "codex");
        expect(codex?.models.map((model) => model.model)).toContain("gpt-plan");
    });
});
