import { generateText, streamText } from "ai";
import { CARD, rule } from "../rules/fixtures";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveCheck } from "@/lib/polar/checkpoints/store";
import { forgetBreakers } from "@/lib/polar/checkpoints/breaker";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";

type Frame = { type: string; actor: unknown; messages: Array<{ role: string; content: Array<Record<string, unknown>> }> };
const state = vi.hoisted(() => ({
    checks: [] as unknown[],
    rules: [] as unknown[],
    asked: [] as unknown[],
    logged: [] as Array<Record<string, unknown>>,
    withheld: new Set<string>(),
    verdict: (_frame: unknown): unknown => ({ ms: 1, verdict: { allowed: true, reason: "", reference: "" } })
}));

vi.mock("@/lib/polar/checkpoints/store", () => ({ activeChecks: async () => state.checks }));
vi.mock("@/lib/polar/checkpoints/send", () => ({
    askCheck: async (_target: unknown, _id: string, body: string) => {
        const frame = JSON.parse(body) as Frame;
        state.asked.push(frame);
        return state.verdict(frame);
    }
}));
vi.mock("@/lib/polar/checkpoints/events", () => ({
    noteCheck: (event: Record<string, unknown>) => state.logged.push(event),
    digestOf: (text: string) => text,
    withhold: async (_user: string, texts: string[]) => texts.forEach((text) => state.withheld.add(text)),
    withheldOf: async () => state.withheld
}));
vi.mock("@/lib/polar/rules/store", () => {
    const subject = async () => ({ userId: "u1", orgIds: ["org-1"], teamIds: ["team-1"], apiKeyId: null, agentId: null });
    return { activeRules: async () => state.rules, subjectOfCall: subject, subjectWith: subject };
});
vi.mock("@/lib/polar/rules/matches", () => ({ noteMatches: () => undefined }));

const { guardModel, guardTexts, assertDirectChannel, rulesConcern } = await import("@/lib/polar/rules/guard");

const check = (over: Partial<ActiveCheck> = {}): ActiveCheck => ({
    id: "check-1",
    name: "Data protection",
    level: "instance",
    ownerId: "",
    mode: "on",
    phases: ["prompt", "tool_call"],
    onFailure: "block",
    includePerson: false,
    teams: [],
    target: { url: "https://dlp.example.com", secret: "", headers: [], timeoutMs: 1000, instance: true },
    ...over
});
const allow = { ms: 1, verdict: { allowed: true, reason: "", reference: "" } };
const deny = (reason = "Not allowed here") => ({ ms: 1, verdict: { allowed: false, reason, reference: "case-1" } });
const denyWhen = (type: string, words = "") => {
    state.verdict = (frame) =>
        (frame as Frame).type === type && JSON.stringify((frame as Frame).messages).includes(words) ? deny() : allow;
};

const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 }
};
const finishReason = { unified: "stop" as const, raw: undefined };

function fake(pieces: string[], sent: string[] = [], tool?: { name: string; input: string }) {
    const call = tool ? [{ type: "tool-call" as const, toolCallId: "c1", toolName: tool.name, input: tool.input }] : [];
    return new MockLanguageModelV4({
        doGenerate: async (params) => {
            sent.push(JSON.stringify(params.prompt));
            return { content: [{ type: "text", text: pieces.join("") }, ...call], finishReason, usage, warnings: [] };
        },
        doStream: async (params) => {
            sent.push(JSON.stringify(params.prompt));
            return {
                stream: simulateReadableStream({
                    chunks: [
                        { type: "text-start" as const, id: "1" },
                        ...pieces.map((delta) => ({ type: "text-delta" as const, id: "1", delta })),
                        { type: "text-end" as const, id: "1" },
                        ...call,
                        { type: "finish" as const, finishReason, usage }
                    ]
                })
            };
        }
    });
}

const guarded = (model: MockLanguageModelV4) =>
    guardModel(model, () => ({ userId: "u1", surface: "chat", canAsk: false, provider: "p", model: "m", costInput: null }));

async function streamed(model: ReturnType<typeof guarded>, prompt: string) {
    const seen: string[] = [];
    let failed: Error | null = null;
    const result = streamText({ model, prompt, maxRetries: 0, onError: () => undefined });
    for await (const part of result.fullStream) {
        if (part.type === "text-delta") seen.push(part.text);
        if (part.type === "tool-call") seen.push(`tool:${part.toolName}`);
        if (part.type === "error") failed = part.error as Error;
    }
    return { seen, failed: failed as Error | null };
}

beforeEach(() => {
    state.checks = [check()];
    state.rules = [];
    state.asked = [];
    state.logged = [];
    state.withheld = new Set();
    state.verdict = () => allow;
    forgetBreakers();
});

describe("a message with an external check", () => {
    it("goes on when the check allows it, and names nobody unless told to", async () => {
        const answer = await streamed(guarded(fake(["Hel", "lo"])), "hi there");
        expect(answer).toEqual({ seen: ["Hel", "lo"], failed: null });
        const [frame] = state.asked as [Frame];
        expect(frame.type).toBe("prompt");
        expect(frame.actor).toEqual({ id: "u1" });
        expect(frame.messages).toEqual([{ role: "user", content: [{ type: "text", text: "hi there" }] }]);
    });

    it("never reaches the model when the check refuses it", async () => {
        denyWhen("prompt");
        const sent: string[] = [];
        const answer = await streamed(guarded(fake(["no"], sent)), "the secret plan");
        expect(sent).toEqual([]);
        expect(answer.failed).toMatchObject({ code: "rule_blocked", message: "Not allowed here" });
        expect(state.logged[0]).toMatchObject({ result: "denied", reference: "case-1", userId: "u1" });
        expect(JSON.stringify(state.logged)).not.toContain("the secret plan");
    });

    it("leaves a refused message out of the next one, so the conversation goes on", async () => {
        denyWhen("prompt", "the secret plan");
        await streamed(guarded(fake(["no"])), "the secret plan");
        const sent: string[] = [];
        const next = await generateText({
            model: guarded(fake(["fine"], sent)),
            maxRetries: 0,
            messages: [
                { role: "user", content: "the secret plan" },
                { role: "user", content: "what time is it" }
            ]
        });
        expect(next.text).toBe("fine");
        expect(sent.join()).not.toContain("the secret plan");
    });

    it("is asked about after the rules, with what they hid still hidden", async () => {
        const cards = { match: "any" as const, conditions: [{ type: "detector" as const, detector: "card" as const }] };
        state.rules = [rule({ action: "redact", when: cards })];
        state.checks = [check({ phases: ["prompt", "answer"] })];
        const answer = await streamed(guarded(fake(["Noted [CARD_1]"])), `my card is ${CARD}`);
        expect(answer.seen.join("")).toBe(`Noted ${CARD}`);
        expect(state.asked).toHaveLength(2);
        expect(JSON.stringify(state.asked)).not.toContain("4111");
    });

    it.each([
        ["block", 0],
        ["allow", 1]
    ] as const)("does what the check says about silence: %s", async (onFailure, reached) => {
        state.checks = [check({ onFailure, phases: ["prompt"] })];
        state.verdict = () => ({ ms: 5, failure: "timeout" });
        const sent: string[] = [];
        const answer = await streamed(guarded(fake(["ok"], sent)), "hi");
        expect(sent).toHaveLength(reached);
        expect((answer.failed as { code?: string } | null)?.code).toBe(reached ? undefined : "rules_unavailable");
        expect(state.logged[0]).toMatchObject({ result: "failed", detail: "timeout" });
    });

    it("only watches in watch mode", async () => {
        state.checks = [check({ mode: "monitor", phases: ["prompt", "tool_call", "answer"] })];
        state.verdict = () => deny();
        const answer = await streamed(guarded(fake(["a", "b"])), "hi");
        expect(answer).toEqual({ seen: ["a", "b"], failed: null });
        await vi.waitFor(() => expect(state.logged).toHaveLength(2));
    });

    it("applies only to the teams and the organization it names", async () => {
        state.verdict = () => deny();
        state.checks = [check({ teams: ["team-2"] }), check({ level: "org", ownerId: "org-2" })];
        expect((await streamed(guarded(fake(["ok"])), "hi")).failed).toBeNull();
        state.checks = [check({ level: "org", ownerId: "org-1", teams: ["team-1"] })];
        expect((await streamed(guarded(fake(["ok"])), "hi")).failed).not.toBeNull();
    });
});

describe("what the model answers", () => {
    it("holds a tool call until it is allowed, and runs none when refused", async () => {
        const tool = { name: "send_mail", input: `{"to":"someone@example.com"}` };
        denyWhen("tool_call", "someone@example.com");
        const answer = await streamed(guarded(fake(["Sending"], [], tool)), "write to them");
        expect(answer.seen).toEqual(["Sending"]);
        expect(answer.failed).toMatchObject({ code: "rule_blocked" });
        const whole = generateText({ model: guarded(fake(["Sending"], [], tool)), prompt: "again", maxRetries: 0 });
        await expect(whole).rejects.toThrow("Not allowed here");
    });

    it("shows nothing of an answer the check refuses", async () => {
        state.checks = [check({ phases: ["answer"] })];
        denyWhen("answer", "salary");
        const answer = await streamed(guarded(fake(["The sal", "ary is"])), "hi");
        expect(answer.seen).toEqual([]);
        expect(answer.failed).not.toBeNull();
    });
});

describe("what is not a chat", () => {
    it("asks about text sent to be spoken or drawn", async () => {
        denyWhen("prompt", "the secret plan");
        const input = { userId: "u1", provider: "p", model: "m", surface: "voice" };
        await expect(guardTexts(input, ["the secret plan"])).rejects.toThrow("Not allowed here");
        await expect(guardTexts(input, ["hello"])).resolves.toEqual(["hello"]);
    });

    it("closes live voice and stored answers while a check is on", async () => {
        await expect(assertDirectChannel("u1", "openai")).rejects.toThrow();
        expect(await rulesConcern("u1")).toBe(true);
        state.checks = [];
        await expect(assertDirectChannel("u1", "openai")).resolves.toBeUndefined();
        expect(await rulesConcern("u1")).toBe(false);
    });
});
