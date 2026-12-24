import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    route: { kind: "server" } as { kind: "computer"; runnerId: string } | { kind: "server" } | { kind: "none" },
    events: [] as unknown[],
    serverInputs: [] as Record<string, unknown>[],
    runnerInputs: [] as Record<string, unknown>[],
    held: new Set<string>()
}));

vi.mock("@polaris/db", () => ({ prisma: { agentRunner: { findMany: vi.fn(async () => []) } } }));
vi.mock("@/lib/computers/computer-commands", () => ({ sendToRunner: vi.fn(async () => true) }));
vi.mock("@/lib/computers/computer-bus", () => ({ onRunnerLive: vi.fn(), publishRunnerLive: vi.fn(async () => undefined) }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example" }));
vi.mock("@/lib/polar/claude-subscription/mcp-token", () => ({ mintTurnToken: (userId: string, turnId: string) => `pct_${userId}.${turnId}` }));
vi.mock("@/lib/polar/claude-subscription/route", () => ({ subscriptionRouteFor: vi.fn(async () => state.route) }));
vi.mock("@/lib/polar/claude-subscription/server-turns", () => ({
    holdsServerTurn: (turnId: string) => state.held.has(turnId),
    runServerSubscriptionTurn: async function* (input: Record<string, unknown>) {
        state.serverInputs.push(input);
        yield* state.events;
    }
}));
vi.mock("@/lib/polar/claude-subscription/turns", async (actual) => ({
    ...(await actual<object>()),
    runSubscriptionTurn: async function* (input: Record<string, unknown>) {
        state.runnerInputs.push(input);
        yield* state.events;
    }
}));

const model = await import("@/lib/polar/claude-subscription/model");

const PROMPT = [{ role: "user" as const, content: [{ type: "text" as const, text: "Hi" }] }];

async function parts(stream: ReadableStream<{ type: string }>): Promise<{ type: string }[]> {
    const out: { type: string }[] = [];
    const reader = stream.getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) out.push(read.value);
    return out;
}

beforeEach(() => {
    state.route = { kind: "server" };
    state.events = [];
    state.serverInputs.length = 0;
    state.runnerInputs.length = 0;
    state.held.clear();
});

describe("a turn of one Claude account", () => {
    it("runs on the server and spends that account", async () => {
        state.events = [{ kind: "finish", reason: "stop" }];
        const { stream } = await model.subscriptionLanguageModel("u1", "sonnet", undefined, "home-row").doStream({ prompt: PROMPT } as never);
        await parts(stream as never);
        expect(state.runnerInputs).toHaveLength(0);
        expect(state.serverInputs[0]).toMatchObject({ account: "home-row" });
    });

    it("sends no account for a turn that names none", async () => {
        state.events = [{ kind: "finish", reason: "stop" }];
        const { stream } = await model.subscriptionLanguageModel("u1", "sonnet").doStream({ prompt: PROMPT } as never);
        await parts(stream as never);
        expect(state.serverInputs[0]).not.toHaveProperty("account");
    });
});

describe("a subscription turn with no computer online", () => {
    it("runs on the server through the same stream, with this turn's MCP token", async () => {
        state.events = [
            { kind: "text", text: "Hello" },
            { kind: "finish", reason: "stop" }
        ];
        const { stream } = await model.subscriptionLanguageModel("u1", "sonnet").doStream({ prompt: PROMPT } as never);
        const types = (await parts(stream as never)).map((part) => part.type);
        expect(types).toEqual(["stream-start", "response-metadata", "text-start", "text-delta", "text-end", "finish"]);
        expect(state.runnerInputs).toHaveLength(0);
        expect(state.serverInputs[0]).toMatchObject({ userId: "u1", model: "sonnet", messages: [{ role: "user", text: "Hi" }] });
        const mcp = state.serverInputs[0]!.mcp as { url: string; token: string };
        expect(mcp.url).toBe("https://polaris.example/api/mcp");
        expect(mcp.token).toBe(`pct_u1.${state.serverInputs[0]!.turnId as string}`);
    });

    it("prefers the person's computer while one is online", async () => {
        state.route = { kind: "computer", runnerId: "runner-1" };
        state.events = [{ kind: "finish", reason: "stop" }];
        await parts((await model.subscriptionLanguageModel("u1", "sonnet").doStream({ prompt: PROMPT } as never)).stream as never);
        expect(state.serverInputs).toHaveLength(0);
        expect(state.runnerInputs[0]).toMatchObject({ runnerId: "runner-1" });
    });

    it("asks to sign in again when the linked subscription is refused", async () => {
        state.events = [{ kind: "error", code: "signed-out" }];
        const error = await model.subscriptionLanguageModel("u1", "sonnet").doStream({ prompt: PROMPT } as never).catch((caught: unknown) => caught);
        expect(model.subscriptionFailureOf(error)).toBe("relink");
    });

    it("says the server could not prepare Claude rather than blaming the person's computer", async () => {
        state.events = [{ kind: "error", code: "not-installed" }];
        const error = await model.subscriptionLanguageModel("u1", "sonnet").doStream({ prompt: PROMPT } as never).catch((caught: unknown) => caught);
        expect(model.subscriptionFailureOf(error)).toBe("server-unavailable");
    });

    it("has nowhere to run with no computer and nothing linked", async () => {
        state.route = { kind: "none" };
        const error = await model.subscriptionLanguageModel("u1", "sonnet").doStream({ prompt: PROMPT } as never).catch((caught: unknown) => caught);
        expect(model.subscriptionFailureOf(error)).toBe("offline");
    });

    it("sends an approval's answer back to the server turn that waits on it", async () => {
        const turnId = "0190a5f2-3333-7000-8000-0000000000aa";
        const approvalId = "0190a5f2-3333-7000-8000-0000000000bb";
        state.held.add(turnId);
        state.route = { kind: "computer", runnerId: "runner-1" };
        state.events = [{ kind: "finish", reason: "stop" }];
        const prompt = [
            ...PROMPT,
            { role: "assistant" as const, content: [{ type: "tool-call" as const, toolCallId: "c1", toolName: "x", input: {} }] },
            {
                role: "tool" as const,
                content: [{ type: "tool-approval-response" as const, approvalId: model.approvalIdFor(turnId, 0, approvalId), approved: false }]
            }
        ];
        await parts((await model.subscriptionLanguageModel("u1", "sonnet").doStream({ prompt } as never)).stream as never);
        expect(state.runnerInputs).toHaveLength(0);
        expect(state.serverInputs[0]).toMatchObject({ turnId, mcp: null, resume: { answers: [{ approvalId, allow: false }] } });
    });

    it("reads the server's failures for the server", () => {
        expect(model.subscriptionFailureFor("signed-out", true)).toBe("relink");
        expect(model.subscriptionFailureFor("not-installed", true)).toBe("server-unavailable");
        expect(model.subscriptionFailureFor("rate-limited", true)).toBe("rate-limited");
        expect(model.subscriptionFailureFor("signed-out")).toBe("signed-out");
        expect(model.subscriptionFailureFor("not-installed")).toBe("not-installed");
    });
});
