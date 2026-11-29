/**
 * BUG-0097: a chain where every paid step is dead in a different way - a paid
 * OpenRouter model on an account that never bought credit (402 "can only
 * afford 50"), a provider that suspended the account (429 insufficient
 * balance), a model the provider does not serve (404), Copilot's 400
 * `model_not_supported` - still answers in the same turn on the free model
 * behind them, and a later turn does not pay those round trips again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({
    prisma: { userModelKey: { updateMany: vi.fn(async () => ({ count: 1 })) } }
}));

const { routeMiddleware } = await import("@/lib/polar/router/chain");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const { resetKeyAdmission } = await import("@/lib/polar/router/limits");

beforeEach(() => {
    resetRouteHealth();
    resetKeyAdmission();
});

function refusal(status: number, body: unknown) {
    return Object.assign(new Error("refused"), { statusCode: status, responseBody: JSON.stringify(body) });
}

const OPENROUTER_PAID = refusal(402, {
    error: {
        message:
            "This request requires more credits, or fewer max_tokens. You requested up to 16384 tokens, but can only afford 50. This account never purchased credits.",
        code: 402
    }
});
const MOONSHOT_SUSPENDED = refusal(429, {
    error: {
        message: "Your account is suspended due to insufficient balance, please recharge your account",
        type: "exceeded_current_quota_error"
    }
});
const GROQ_GONE = refusal(404, {
    error: { message: "The model `x` does not exist", type: "invalid_request_error", code: "model_not_found" }
});
const COPILOT_UNSUPPORTED = refusal(400, {
    error: { message: "The requested model is not supported.", code: "model_not_supported" }
});

function fakeModel(modelId: string, answer: () => Promise<unknown>) {
    return { specificationVersion: "v4", provider: "test.chat", modelId, supportedUrls: {}, doGenerate: vi.fn(answer), doStream: vi.fn(answer) };
}

const step = (model: ReturnType<typeof fakeModel>, provider: string, keyId: string, free = false) => ({
    model: () => model as never,
    modelId: model.modelId,
    provider,
    free,
    reasoning: false,
    keyId,
    routeReasoning: "inherit" as const
});

const params = { prompt: [], maxOutputTokens: 16_384 } as never;
const generate = (middleware: ReturnType<typeof routeMiddleware>) =>
    middleware.wrapGenerate!({ doGenerate: vi.fn(), doStream: vi.fn(), params, model: {} as never });

describe("a chain of dead paid steps", () => {
    it("reaches the working free model in one turn, and the next turn skips the dead ones", async () => {
        const paid = fakeModel("qwen/qwen3-coder-next", () => Promise.reject(OPENROUTER_PAID));
        const moonshot = fakeModel("kimi-k2", () => Promise.reject(MOONSHOT_SUSPENDED));
        const groq = fakeModel("gone-model", () => Promise.reject(GROQ_GONE));
        const copilot = fakeModel("gpt-x", () => Promise.reject(COPILOT_UNSUPPORTED));
        const free = fakeModel("meta-llama/llama-3.3-70b-instruct:free", async () => "free answered");
        const steps = [
            step(paid, "openrouter", "or-1"),
            step(moonshot, "moonshot", "ms-1"),
            step(groq, "groq", "gq-1"),
            step(copilot, "github-copilot", "cp-1"),
            step(free, "openrouter", "or-1", true)
        ];
        const sleep = vi.fn(async () => undefined);
        const answered = vi.fn();
        await expect(generate(routeMiddleware(steps, { sleep, onAnswered: answered }))).resolves.toBe("free answered");
        expect(answered).toHaveBeenCalledWith(4, "credit");
        // Nothing waited: every refusal was one another step could avoid.
        expect(sleep).not.toHaveBeenCalled();

        // The next turn: the dead credentials and models are remembered.
        for (const model of [paid, moonshot, groq, copilot, free]) model.doGenerate.mockClear();
        await expect(generate(routeMiddleware(steps, { sleep }))).resolves.toBe("free answered");
        expect(moonshot.doGenerate).not.toHaveBeenCalled();
        expect(groq.doGenerate).not.toHaveBeenCalled();
        expect(free.doGenerate).toHaveBeenCalledTimes(1);
    });
});
