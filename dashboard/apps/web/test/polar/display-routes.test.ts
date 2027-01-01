/**
 * Polar's chat display settings and a chat's own usage: defaults with no row,
 * every change validated and written for its owner only, and a chat's total
 * summed for the person who owns it and nobody else.
 */

import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const MINE = "11111111-1111-4111-8111-111111111111";
const THEIRS = "22222222-2222-4222-8222-222222222222";

const state = {
    preference: null as null | Record<string, unknown>,
    upserts: [] as { where: unknown; create: unknown; update: unknown }[],
    aggregates: [] as { where: unknown }[],
    counts: [] as { where: unknown }[]
};

vi.mock("@/lib/api-session", () => ({
    apiUser: async () => ({ id: "u1", name: "Ana", viewingAs: null })
}));
vi.mock("@/lib/polar/access", async () =>
    (await import("./fixtures/open-polar-access")).openPolarAccess()
);
vi.mock("@polaris/db", () => ({
    prisma: {
        polarPreference: {
            findUnique: async () => state.preference,
            upsert: async (args: {
                where: unknown;
                create: unknown;
                update: Record<string, boolean | string | null>;
            }) => {
                state.upserts.push(args);
                return { memory: true, ...args.update };
            }
        },
        polarThread: {
            findFirst: async (args: { where: { id: string; userId: string } }) =>
                args.where.id === MINE && args.where.userId === "u1" ? { id: MINE } : null
        },
        polarUsage: {
            aggregate: async (args: { where: unknown }) => {
                state.aggregates.push(args);
                return {
                    _count: { _all: 3 },
                    _sum: { inputTokens: 1200, outputTokens: 300, costUsd: 0.02 }
                };
            },
            count: async (args: { where: unknown }) => {
                state.counts.push(args);
                return 1;
            }
        }
    }
}));

const preferences = await import("@/app/api/polar/preferences/route");
const usage = await import("@/app/api/polar/threads/[id]/usage/route");

const patch = (body: unknown) =>
    preferences.PATCH(
        new Request("http://x", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
        })
    );
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
    state.preference = null;
    state.upserts = [];
    state.aggregates = [];
    state.counts = [];
});

describe("chat display settings", () => {
    it("are all on but reopening the last chat for a person with no row yet", async () => {
        expect(await (await preferences.GET()).json()).toEqual({
            tourSeen: false,
            memory: true,
            notices: {},
            showTokens: true,
            showCost: true,
            showContextBar: true,
            autoCompact: true,
            reopenLastChat: false,
            transcriptionModel: null,
            suggestions: true,
            helperModel: null,
            improveModel: null,
            writingContext: "",
            writingSkills: [],
            sessionEngine: null,
            codeTheme: "polaris",
            codeSteps: null,
            codeSuggestions: true,
            workflowSize: null,
            maxConcurrentAgents: null
        });
    });

    it("read what is stored", async () => {
        state.preference = {
            memory: false,
            showTokens: false,
            showCost: true,
            showContextBar: false,
            autoCompact: true,
            reopenLastChat: true,
            transcriptionModel: "groq/whisper-large-v3-turbo",
            suggestions: false,
            helperModel: { provider: "openai", model: "gpt-mini", payer: "own" },
            improveModel: { provider: "groq", model: "llama-small", payer: null },
            writingContext: "I sign as Ana.",
            writingSkills: ["Tone"],
            sessionEngine: "opencode",
            codeTheme: "nord",
            codeSteps: null,
            codeSuggestions: false,
            workflowSize: "small",
            tourSeen: true,
            maxConcurrentAgents: 6,
            notices: { finished: "never" }
        };
        expect(await (await preferences.GET()).json()).toEqual(state.preference);
    });

    it("read an older row, or a helper model that no longer reads, as the defaults", async () => {
        state.preference = { memory: true, helperModel: { provider: "openai" } };
        expect(await (await preferences.GET()).json()).toMatchObject({
            suggestions: true,
            helperModel: null
        });
    });

    it("store a helper model and switch suggestions off", async () => {
        const chosen = { provider: "openai", model: "gpt-mini", payer: null };
        const response = await patch({ suggestions: false, helperModel: chosen });
        expect(response.status).toBe(200);
        expect(state.upserts[0]?.update).toEqual({ suggestions: false, helperModel: chosen });
    });

    it("change one switch for its owner only, and answer the whole result", async () => {
        const response = await patch({ showCost: false });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ showCost: false, showTokens: true });
        expect(state.upserts).toEqual([
            {
                where: { userId: "u1" },
                create: { userId: "u1", showCost: false },
                update: { showCost: false },
                select: expect.any(Object)
            }
        ]);
    });

    it("store the dictation model, clear it, and refuse one that is not a pick", async () => {
        const picked = await patch({ transcriptionModel: "deepgram/nova-3" });
        expect(picked.status).toBe(200);
        expect(await picked.json()).toMatchObject({ transcriptionModel: "deepgram/nova-3" });
        expect((await patch({ transcriptionModel: null })).status).toBe(200);
        expect(state.upserts.map((entry) => entry.update)).toEqual([
            { transcriptionModel: "deepgram/nova-3" },
            { transcriptionModel: null }
        ]);
        expect((await patch({ transcriptionModel: "not a model" })).status).toBe(400);
        expect((await patch({ transcriptionModel: 3 })).status).toBe(400);
        expect(state.upserts).toHaveLength(2);
    });

    it("store the session engine, put it back to Automatic, and refuse one that is not an engine id", async () => {
        expect((await patch({ sessionEngine: "opencode" })).status).toBe(200);
        expect((await patch({ sessionEngine: null })).status).toBe(200);
        expect(state.upserts.map((entry) => entry.update)).toEqual([{ sessionEngine: "opencode" }, { sessionEngine: null }]);
        expect((await patch({ sessionEngine: "Not An Engine" })).status).toBe(400);
        expect((await patch({ sessionEngine: 3 })).status).toBe(400);
        expect(state.upserts).toHaveLength(2);
    });

    it("store Code's theme and refuse one that is not a theme", async () => {
        expect((await patch({ codeTheme: "gruvbox" })).status).toBe(200);
        expect(state.upserts.map((entry) => entry.update)).toEqual([{ codeTheme: "gruvbox" }]);
        expect((await patch({ codeTheme: "matrix" })).status).toBe(400);
        expect((await patch({ codeTheme: null })).status).toBe(400);
        expect((await patch({ codeSteps: "detailed" })).status).toBe(200);
        expect(state.upserts.at(-1)?.update).toEqual({ codeSteps: "detailed" });
        expect((await patch({ codeSteps: "loud" })).status).toBe(400);
        expect(state.upserts).toHaveLength(2);
    });

    it("store the subagent size and agents at once, back to the default with null, and refuse others", async () => {
        expect((await patch({ workflowSize: "large", maxConcurrentAgents: 8 })).status).toBe(200);
        expect(state.upserts.at(-1)?.update).toEqual({ workflowSize: "large", maxConcurrentAgents: 8 });
        expect((await patch({ workflowSize: null, maxConcurrentAgents: null })).status).toBe(200);
        expect(state.upserts.at(-1)?.update).toEqual({ workflowSize: null, maxConcurrentAgents: null });
        expect((await patch({ workflowSize: "huge" })).status).toBe(400);
        expect((await patch({ maxConcurrentAgents: 0 })).status).toBe(400);
        expect((await patch({ maxConcurrentAgents: 21 })).status).toBe(400);
        expect((await patch({ maxConcurrentAgents: 2.5 })).status).toBe(400);
        expect(state.upserts).toHaveLength(2);
    });

    it("refuse an empty change, an unknown key and a value that is not a switch", async () => {
        expect((await patch({})).status).toBe(400);
        expect((await patch({ showCost: false, theme: "dark" })).status).toBe(400);
        expect((await patch({ autoCompact: "no" })).status).toBe(400);
        expect((await patch({ helperModel: { provider: "openai" } })).status).toBe(400);
        expect((await patch({ suggestions: "yes" })).status).toBe(400);
        expect(state.upserts).toEqual([]);
    });
});

describe("a chat's usage", () => {
    it("sums the owner's answers in that chat", async () => {
        const response = await usage.GET(new Request("http://x"), params(MINE));
        expect(await response.json()).toEqual({
            answers: 3,
            inputTokens: 1200,
            outputTokens: 300,
            costUsd: 0.02,
            unpriced: 1
        });
        expect(state.aggregates[0]?.where).toEqual({ userId: "u1", threadId: MINE });
        expect(state.counts[0]?.where).toEqual({ userId: "u1", threadId: MINE, costUsd: null });
    });

    it("is not found for somebody else's chat or a malformed id, and sums nothing", async () => {
        expect((await usage.GET(new Request("http://x"), params(THEIRS))).status).toBe(404);
        expect((await usage.GET(new Request("http://x"), params("nope"))).status).toBe(404);
        expect(state.aggregates).toEqual([]);
    });
});
