/**
 * The summaries compression writes: on the call's own routed model (never
 * another provider), remembered so a long chat pays for each once, recorded as
 * usage, and never able to fail a turn. A Fusion call is only compressed
 * losslessly.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";

const state = vi.hoisted(() => ({
    generated: [] as Array<{ model: unknown; prompt: string }>,
    recorded: [] as Array<Record<string, unknown>>,
    mode: "off" as string,
    fail: false
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(), getSession: vi.fn() }));
vi.mock("ai", async (original) => ({
    ...(await original<typeof import("ai")>()),
    generateText: vi.fn(async (input: { model: unknown; prompt: string }) => {
        if (state.fail) throw new Error("provider down");
        state.generated.push({ model: input.model, prompt: input.prompt });
        return { text: "Summary.", totalUsage: { inputTokens: 100, outputTokens: 10 } };
    })
}));
vi.mock("@/lib/polar/quality/settings", () => ({
    qualitySettings: vi.fn(async () => ({ compressChat: state.mode, compressApi: state.mode, presets: [], defaultPreset: null }))
}));
vi.mock("@/lib/polar/usage", () => ({
    answerUsage: (usage: unknown) => usage,
    recordPolarUsage: vi.fn(async (input: Record<string, unknown>) => {
        state.recorded.push(input);
    }),
    routeRecord: () => ({ keyId: null, fellBack: null })
}));
vi.mock("@/lib/polar/models", () => ({
    answeredBy: (resolved: { option: unknown; credential: unknown }) => resolved
}));

const { compressForChat, forgetSummaries, summarizerFor } = await import("@/lib/polar/quality/summarizer");
const { compressCall } = await import("@/lib/polar/quality/compat-quality");

const routed = {
    model: { id: "the-routed-model" },
    option: { provider: "groq", model: "llama", costInput: null, costOutput: null },
    credential: { source: "own" }
} as never;

function longChat(): ModelMessage[] {
    const messages: ModelMessage[] = [{ role: "user", content: "first" }];
    for (let turn = 0; turn < 6; turn++) {
        messages.push({ role: "assistant", content: "word ".repeat(1_500) });
        messages.push({ role: "user", content: `turn ${turn}` });
    }
    return messages;
}

beforeEach(() => {
    state.generated.length = 0;
    state.recorded.length = 0;
    state.mode = "off";
    state.fail = false;
    forgetSummaries();
});

describe("the summarizer", () => {
    it("writes on the call's own routed model and records it", async () => {
        const summarize = summarizerFor("u1", routed, undefined, "api");
        expect(await summarize({ system: "s", prompt: "p" })).toBe("Summary.");
        expect(state.generated[0]!.model).toEqual({ id: "the-routed-model" });
        await new Promise((next) => setTimeout(next, 0));
        expect(state.recorded[0]).toMatchObject({ userId: "u1", provider: "groq", model: "llama", surface: "api" });
    });

    it("pays for the same summary once per person", async () => {
        const summarize = summarizerFor("u1", routed, undefined, "api");
        await summarize({ system: "s", prompt: "same" });
        await summarize({ system: "s", prompt: "same" });
        expect(state.generated).toHaveLength(1);
        await summarizerFor("u2", routed, undefined, "api")({ system: "s", prompt: "same" });
        expect(state.generated).toHaveLength(2);
    });
});

describe("chat compression", () => {
    it("is off until the person turns it on", async () => {
        const messages = longChat();
        expect(await compressForChat("u1", messages, routed)).toBe(messages);
        state.mode = "standard";
        const compressed = await compressForChat("u1", messages, routed);
        expect(JSON.stringify(compressed)).toContain("Summary of the earlier conversation");
        expect(compressed.at(-1)).toEqual(messages.at(-1));
    });

    it("sends the messages as they were when anything fails", async () => {
        state.mode = "aggressive";
        state.fail = true;
        const messages = longChat();
        const out = await compressForChat("u1", messages, routed);
        expect(out.at(-1)).toEqual(messages.at(-1));
        expect(JSON.stringify(out)).not.toContain("Summary of the earlier conversation");
    });
});

describe("API compression", () => {
    const callOf = (model: string) => ({
        caller: { userId: "u1" },
        model,
        messages: longChat(),
        signal: new AbortController().signal
    });

    it("runs the header's mode over the person's default", async () => {
        state.mode = "off";
        const call = callOf("groq/llama");
        const result = await compressCall(new Request("https://x/v1", { headers: { "X-Polar-Compress": "aggressive" } }), call as never, {
            resolved: routed
        } as never);
        expect(result?.mode).toBe("aggressive");
        expect(result!.savedTokens).toBeGreaterThan(0);
        expect(call.messages).toBe(result!.messages);
        expect(await compressCall(new Request("https://x/v1"), callOf("groq/llama") as never, { resolved: routed } as never)).toBeNull();
    });

    it("only compresses a Fusion call losslessly", async () => {
        const result = await compressCall(
            new Request("https://x/v1", { headers: { "X-Polar-Compress": "standard" } }),
            callOf("fusion") as never,
            { resolved: routed } as never
        );
        expect(result?.mode).toBe("lossless");
        expect(state.generated).toHaveLength(0);
    });
});
