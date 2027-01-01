/**
 * What a chat run spent counts towards the limits however it ended: a run that
 * failed after paid steps cost what those steps cost.
 */

import type { LanguageModelUsage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    steps: [] as unknown[],
    fails: false,
    spent: 0,
    stops: [] as boolean[],
    record: vi.fn(async (_row: unknown) => undefined)
}));
const usage = (input: number, output: number): LanguageModelUsage =>
    ({
        inputTokens: input,
        outputTokens: output,
        totalTokens: input + output,
        inputTokenDetails: {
            noCacheTokens: input,
            cacheReadTokens: undefined,
            cacheWriteTokens: undefined
        },
        outputTokenDetails: { textTokens: output, reasoningTokens: undefined }
    }) as LanguageModelUsage;

vi.mock("ai", () => ({
    stepCountIs: () => () => false,
    generateText: async ({
        onStepFinish,
        stopWhen
    }: {
        onStepFinish: (step: unknown) => Promise<void>;
        stopWhen: (() => boolean)[];
    }) => {
        for (const step of state.steps) {
            await onStepFinish({
                usage: step,
                content: [],
                text: "",
                toolCalls: [],
                toolResults: []
            });
            state.stops.push(stopWhen.some((stop) => stop()));
        }
        if (state.fails) throw new Error("the provider hung up");
        return { text: "Done.", totalUsage: state.steps.at(-1) };
    }
}));
vi.mock("@/lib/mcp/acting-user", () => ({ actingUser: async (id: string) => ({ id }) }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: true }) }));
vi.mock("@/lib/polar/turn-plan", () => ({
    lastPolarChoice: async () => null,
    planPolarTurn: async () => ({
        resolved: {
            model: {},
            option: { provider: "p", model: "m" },
            credential: { source: "own" }
        }
    })
}));
vi.mock("@/lib/polar/agents/shared", async (actual) => ({
    ...(await actual<object>()),
    agentTurnChoices: () => [{}]
}));
vi.mock("@/lib/polar/agents/store", () => ({ agentFor: async () => ({}) }));
vi.mock("@/lib/polar/threads", () => ({
    getPolarThread: async () => null,
    ensurePolarThread: async () => ({}),
    changePolarThread: async () => undefined,
    savePolarMessages: async () => undefined
}));
vi.mock("@/lib/polar/usage", () => ({
    polarLimitReached: async () => false,
    answerUsage: (used: LanguageModelUsage) => ({
        costUsd: ((used.inputTokens ?? 0) + (used.outputTokens ?? 0)) / 1000
    }),
    recordPolarUsage: state.record,
    routeRecord: () => ({})
}));
vi.mock("@/lib/polar/tool-relevance", () => ({
    FIND_TOOLS: "find_tools",
    findToolsTool: () => ({}),
    activeToolNames: () => [],
    nextStep: () => ({})
}));
vi.mock("@/lib/polar/always-on/toolkit", () => ({
    agentToolkit: async () => ({
        catalog: [],
        tools: {},
        approval: {},
        always: [],
        title: (name: string) => name
    })
}));
vi.mock("@/lib/polar/always-on/memory", () => ({ notesPrompt: async () => "" }));
vi.mock("@/lib/polar/always-on/notify", () => ({ waiting: async () => undefined }));
vi.mock("@/lib/polar/always-on/db", () => ({
    alwaysOnDb: () => ({
        polarAgentRun: {
            updateMany: async () => ({ count: 1 }),
            aggregate: async () => ({ _sum: { costUsd: state.spent } })
        }
    })
}));

import { runChat, usageOfSteps } from "@/lib/polar/always-on/run-chat";

const run = (trigger = "schedule") =>
    runChat(
        { id: "agent", name: "Sales", instructions: "Sell.", permission: null } as never,
        { id: "run", userId: "owner", trigger, input: "", threadId: null } as never,
        new AbortController().signal
    );

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.fails = false;
    state.spent = 0;
    state.stops = [];
    state.steps = [usage(1000, 500), usage(2000, 500)];
});

describe("a run that fails", () => {
    it("costs what its finished steps did, and records it", async () => {
        state.fails = true;
        expect(await run()).toEqual({ ok: false, error: "failed", costUsd: 4 });
        expect(state.record).toHaveBeenCalledOnce();
    });

    it("costs nothing when it never finished one", async () => {
        state.fails = true;
        state.steps = [];
        expect(await run()).toEqual({ ok: false, error: "failed", costUsd: 0 });
        expect(state.record).not.toHaveBeenCalled();
    });
});

describe("the day's spending", () => {
    // The default limit is 2; the steps cost 1.5 and 2.5.
    it("stops a run between steps once it is spent, unless started by hand", async () => {
        await run();
        expect(state.stops).toEqual([false, true]);
        state.stops = [];
        state.spent = 0.6;
        await run();
        expect(state.stops).toEqual([true, true]);
        state.stops = [];
        await run("manual");
        expect(state.stops).toEqual([false, false]);
    });
});

describe("usageOfSteps", () => {
    it("adds what was counted and leaves out what never was", () => {
        const total = usageOfSteps([usage(10, 1), usage(20, 2)]);
        expect(total).toMatchObject({ inputTokens: 30, outputTokens: 3, totalTokens: 33 });
        expect(total.inputTokenDetails.noCacheTokens).toBe(30);
        expect(total.inputTokenDetails.cacheReadTokens).toBeUndefined();
    });
});
