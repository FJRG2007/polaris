/**
 * A repository run's call through the gateway: what it spends is recorded as a
 * Polar usage row and added to the run's own totals.
 */

import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    recorded: [] as Record<string, unknown>[],
    runWrites: [] as { data: Record<string, unknown> }[],
    options: [] as Record<string, unknown>[],
    /** The model keeps writing and never finishes. */
    endless: false
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            updateMany: async (args: { data: Record<string, unknown> }) => {
                state.runWrites.push(args);
                return { count: 1 };
            }
        }
    }
}));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
vi.mock("@/lib/agents/session-service", () => ({ nativeSessionForToken: async () => null }));
vi.mock("@/lib/agents/run-model-key", () => ({
    runForModelToken: async () => ({ runId: "run-1", userId: "user-1", model: "chatgpt-plan.row-1/gpt" })
}));
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: true, spend: true, web: false, connectors: false })
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/polar/gateway/profiles", () => ({
    bindingForKey: async () => ({ profile: null, orgId: null }),
    stillOnRoster: async () => true,
    verifyUrlToken: async () => null,
    isCapped: () => false,
    capReached: () => null,
    profileSpend: async () => ({ requests: 0, tokens: 0 })
}));
vi.mock("@/lib/polar/gateway/settings", async (actual) => ({
    ...(await actual<typeof import("@/lib/polar/gateway/settings")>()),
    gatewaySettings: async () =>
        (await actual<typeof import("@/lib/polar/gateway/settings")>()).DEFAULT_GATEWAY_SETTINGS
}));
vi.mock("@/lib/polar/router/store", async () => {
    const { POLAR_ROUTING_DEFAULTS } = await import("@/lib/polar/routing");
    return { polarRouting: async () => POLAR_ROUTING_DEFAULTS };
});

const OPTION = {
    provider: "chatgpt-plan.row-1",
    providerName: "ChatGPT",
    model: "gpt",
    name: "GPT",
    reasoning: true,
    attachment: false,
    contextTokens: 0,
    providerContextTokens: null,
    costInput: null,
    costOutput: null,
    inputs: [],
    releaseDate: null
};

vi.mock("@/lib/polar/models", () => ({
    answeredBy: <T>(resolved: T) => resolved,
    failedTurn: <T>(resolved: T) => ({ ...resolved, tried: [] }),
    polarCatalogue: async () => [
        { provider: OPTION.provider, name: "ChatGPT", payers: ["own"], models: [OPTION] }
    ],
    resolvePolarModel: async (...args: unknown[]) => {
        state.options.push(args[4] as Record<string, unknown>);
        return {
            option: OPTION,
            credential: { provider: "openai", secret: "", source: "own", keyId: "row-1" },
            model: {
                specificationVersion: "v4",
                provider: "test",
                modelId: "gpt",
                supportedUrls: {},
                doStream: async () => ({
                    stream: new ReadableStream({
                        start(controller) {
                            controller.enqueue({ type: "stream-start", warnings: [] });
                            controller.enqueue({ type: "text-start", id: "t" });
                            controller.enqueue({ type: "text-delta", id: "t", delta: "ok" });
                            if (state.endless) {
                                const more = setInterval(() => {
                                    try {
                                        controller.enqueue({ type: "text-delta", id: "t", delta: "ok" });
                                    } catch {
                                        clearInterval(more);
                                    }
                                }, 10);
                                setTimeout(() => clearInterval(more), 2_000);
                                return;
                            }
                            controller.enqueue({ type: "text-end", id: "t" });
                            controller.enqueue({
                                type: "finish",
                                finishReason: { unified: "stop", raw: "stop" },
                                usage: {
                                    inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined },
                                    outputTokens: { total: 5, text: 5, reasoning: undefined }
                                }
                            });
                            controller.close();
                        }
                    })
                })
            }
        };
    }
}));
vi.mock("@/lib/polar/usage", async (actual) => ({
    ...(await actual<typeof import("@/lib/polar/usage")>()),
    recordPolarUsage: async (input: Record<string, unknown>) => void state.recorded.push(input),
    polarLimitReached: async () => null
}));

const { createChatCompletion } = await import("@/lib/polar/compat/chat");

describe("a run's call", () => {
    it("records its usage with the account that paid, and on the run", async () => {
        const response = await createChatCompletion(
            new Request("http://polaris.test/api/v1/chat/completions", {
                method: "POST",
                headers: { authorization: "Bearer rn.key", "content-type": "application/json" },
                body: JSON.stringify({ model: "gpt", messages: [{ role: "user", content: "hi" }] })
            })
        );
        expect(response.status).toBe(200);
        await vi.waitFor(() => expect(state.runWrites).toHaveLength(3));
        expect(state.options[0]).toMatchObject({ planAccounts: true });
        expect(state.recorded).toHaveLength(1);
        expect(state.recorded[0]).toMatchObject({
            provider: "chatgpt-plan.row-1",
            model: "gpt",
            keyId: "row-1",
            surface: "api",
            usage: { inputTokens: 12, outputTokens: 5 },
            // The made-up `run:<id>` profile is not a stored id.
            gateway: { profileId: null }
        });
        expect(state.runWrites[2]!.data).toEqual({ tokensIn: { increment: 12 }, tokensOut: { increment: 5 } });
    });
});

describe("a client that hangs up", () => {
    it("is still counted, by estimate", async () => {
        state.endless = true;
        state.recorded.length = 0;
        const response = await createChatCompletion(
            new Request("http://polaris.test/api/v1/chat/completions", {
                method: "POST",
                headers: { authorization: "Bearer rn.key", "content-type": "application/json" },
                body: JSON.stringify({ model: "gpt", stream: true, messages: [{ role: "user", content: "hello there" }] })
            })
        );
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        for (let seen = ""; !seen.includes('"ok"'); ) seen += decoder.decode((await reader.read()).value);
        await reader.cancel();
        await vi.waitFor(() => expect(state.recorded).toHaveLength(1));
        expect(state.recorded[0]).toMatchObject({ usage: { inputTokens: 3 } });
        expect((state.recorded[0]!.usage as { outputTokens: number }).outputTokens).toBeGreaterThan(0);
        state.endless = false;
    });
});
