import { generateText, streamText } from "ai";
import { CARD, contains, rule } from "./fixtures";
import type { Rule } from "@/lib/polar/rules/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";

const state = vi.hoisted(() => ({
    rules: [] as unknown[],
    broken: false,
    logged: [] as unknown[]
}));

vi.mock("@/lib/polar/rules/store", async () => {
    const { unavailable } = await import("@/lib/polar/rules/errors");
    return {
        activeRules: async () => {
            if (state.broken) throw unavailable();
            return state.rules;
        },
        subjectOfCall: async (userId: string) => ({
            userId,
            orgIds: [],
            teamIds: [],
            apiKeyId: null,
            agentId: null
        })
    };
});
vi.mock("@/lib/polar/rules/matches", () => ({
    noteMatches: (matched: unknown[]) => state.logged.push(...matched)
}));
vi.mock("@/lib/polar/rules/db", () => ({
    rulesDb: () => ({ polarRuleGrant: { findMany: async () => [] } })
}));

const { guardModel, guardTexts, assertDirectChannel } = await import("@/lib/polar/rules/guard");

const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 }
};
const finishReason = { unified: "stop" as const, raw: undefined };

/** A model that answers `pieces`, and keeps what it was sent. */
function fake(pieces: string[], sent: string[], tool?: { name: string; input: string }) {
    return new MockLanguageModelV4({
        doGenerate: async (params) => {
            sent.push(JSON.stringify(params.prompt));
            return {
                content: [{ type: "text", text: pieces.join("") }],
                finishReason,
                usage,
                warnings: []
            };
        },
        doStream: async (params) => {
            sent.push(JSON.stringify(params.prompt));
            return {
                stream: simulateReadableStream({
                    chunks: [
                        { type: "text-start" as const, id: "1" },
                        ...pieces.map((delta) => ({ type: "text-delta" as const, id: "1", delta })),
                        { type: "text-end" as const, id: "1" },
                        ...(tool
                            ? [
                                  {
                                      type: "tool-call" as const,
                                      toolCallId: "c1",
                                      toolName: tool.name,
                                      input: tool.input
                                  }
                              ]
                            : []),
                        { type: "finish" as const, finishReason, usage }
                    ]
                })
            };
        }
    });
}

const guarded = (model: MockLanguageModelV4, canAsk = false) =>
    guardModel(model, () => ({
        userId: "u1",
        surface: "test",
        canAsk,
        provider: "p",
        model: "m",
        costInput: null
    }));

async function streamed(model: ReturnType<typeof guarded>, prompt: string) {
    let out = "";
    let failed: unknown = null;
    const result = streamText({ model, prompt, maxRetries: 0, onError: () => undefined });
    for await (const part of result.fullStream) {
        if (part.type === "text-delta") out += part.text;
        if (part.type === "error") failed = part.error;
    }
    return { out, failed: failed as Error & { code: string } };
}

beforeEach(() => {
    state.rules = [];
    state.broken = false;
    state.logged = [];
});

const redactCards = (): Rule =>
    rule({
        action: "redact",
        when: { match: "any", conditions: [{ type: "detector", detector: "card" }] }
    });

describe("a guarded model", () => {
    it("never sends what a rule redacts, and puts it back in the answer", async () => {
        state.rules = [redactCards()];
        const sent: string[] = [];
        const model = guarded(fake(["Your card [CA", "RD_1] is noted."], sent));
        const answer = await streamed(model, `My card is ${CARD}`);
        expect(sent.join()).not.toContain("4111");
        expect(sent.join()).toContain("[CARD_1]");
        expect(answer.out).toBe(`Your card ${CARD} is noted.`);
        const whole = await generateText({ model, prompt: `My card is ${CARD}`, maxRetries: 0 });
        expect(whole.text).toBe(`Your card ${CARD} is noted.`);
        expect(JSON.stringify(state.logged)).not.toContain("4111 1111");
    });

    it("does not reach the provider when the prompt is blocked", async () => {
        state.rules = [
            rule({ action: "block", when: contains("falcon"), message: "Not that project." })
        ];
        const sent: string[] = [];
        const answer = await streamed(guarded(fake(["ok"], sent)), "about falcon");
        expect(sent).toEqual([]);
        expect(answer.failed.message).toBe("Not that project.");
    });

    it("withholds, rather than refuses, what an earlier turn said", async () => {
        state.rules = [rule({ action: "block", when: contains("falcon") })];
        const sent: string[] = [];
        await generateText({
            model: guarded(fake(["ok"], sent)),
            messages: [
                { role: "user", content: "about falcon" },
                { role: "assistant", content: "no" },
                { role: "user", content: "something else" }
            ],
            maxRetries: 0
        });
        expect(sent.join()).not.toContain("falcon");
        expect(sent.join()).toContain("[TEXT_1]");
    });

    it("lets the next message through after one that was refused and never answered", async () => {
        state.rules = [rule({ action: "block", when: contains("falcon") })];
        const sent: string[] = [];
        const ask = (last: string) =>
            generateText({
                model: guarded(fake(["ok"], sent)),
                messages: [
                    { role: "user", content: "about falcon" },
                    { role: "user", content: last }
                ],
                maxRetries: 0
            });
        await ask("something else");
        expect(sent.join()).toContain("something else");
        expect(sent.join()).not.toContain("falcon");
        await expect(ask("falcon again")).rejects.toThrow();
    });

    it("stops a tool call before it can run", async () => {
        state.rules = [
            rule({
                phases: ["tool_call"],
                action: "block",
                when: { match: "all", conditions: [{ type: "tool", names: ["shell"] }] }
            })
        ];
        const answer = await streamed(
            guarded(fake(["hi"], [], { name: "shell", input: "{}" })),
            "go"
        );
        expect(answer.failed.message).toContain("Blocked by the rule");
    });

    it("refuses an ask where nobody can be asked, and asks where somebody can", async () => {
        state.rules = [rule({ phases: ["prompt"], action: "ask", when: contains("deploy") })];
        const sent: string[] = [];
        expect((await streamed(guarded(fake(["ok"], sent)), "deploy it")).failed.code).toBe(
            "rule_blocked"
        );
        expect((await streamed(guarded(fake(["ok"], sent), true), "deploy it")).failed.code).toBe(
            "rule_ask"
        );
        expect(sent).toEqual([]);
    });

    it("sends nothing while the rules cannot be read", async () => {
        state.broken = true;
        const sent: string[] = [];
        const answer = await streamed(guarded(fake(["ok"], sent)), "hello");
        expect(sent).toEqual([]);
        expect(answer.failed.code).toBe("rules_unavailable");
        await expect(
            guardTexts({ userId: "u1", provider: "p", model: "m", surface: "x" }, ["a"])
        ).rejects.toThrow();
        await expect(assertDirectChannel("u1", "openai")).rejects.toThrow();
    });

    it("keeps direct audio closed while a rule would have to act", async () => {
        state.rules = [redactCards()];
        await expect(assertDirectChannel("u1", "openai")).rejects.toThrow(/Live voice is off/);
        state.rules = [];
        await expect(assertDirectChannel("u1", "openai")).resolves.toBeUndefined();
    });
});
