/**
 * Polar's router walks every step of its plan - the chosen model on each of
 * its provider's keys, then the fallbacks - until one answers: a refused key
 * hands the call to the next key of the same provider, an outage to another
 * provider, a key with no credit to a free model, and only the last step
 * standing is retried after a wait. A stream that fails before it says
 * anything is routed past like a refusal.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    updates: [] as Array<{ where: unknown; data: Record<string, unknown> }>
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            updateMany: vi.fn(async (args: { where: unknown; data: Record<string, unknown> }) => {
                db.updates.push(args);
                return { count: 1 };
            })
        }
    }
}));

const { routeMiddleware, backoffMs, heldStream, isRoutable, NoRouteError, callTokens, RETRY, TRANSIENT_KINDS } =
    await import("@/lib/polar/router/chain");
const { resetRouteHealth, coolingOf } = await import("@/lib/polar/router/health");
const { resetKeyAdmission } = await import("@/lib/polar/router/limits");
const { classifyProviderFailure } = await import("@/lib/polar/provider-failure");

beforeEach(() => {
    db.updates.length = 0;
    resetRouteHealth();
    resetKeyAdmission();
});

function refusal(status: number, body: unknown, headers?: Record<string, string>) {
    return Object.assign(new Error("refused"), {
        statusCode: status,
        responseBody: JSON.stringify(body),
        ...(headers ? { responseHeaders: headers } : {})
    });
}

const GROQ_RATE = refusal(429, {
    error: { message: "Rate limit reached", type: "tokens", code: "rate_limit_exceeded" }
});
const GROQ_KEY = refusal(401, {
    error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" }
});
const DEEPSEEK_BALANCE = refusal(402, {
    error: { message: "Insufficient Balance", type: "unknown_error", code: "invalid_request_error" }
});
const ANTHROPIC_OVERLOADED = refusal(529, {
    type: "error",
    error: { type: "overloaded_error", message: "Overloaded" }
});
const BAD_REQUEST = refusal(400, { error: { message: "messages: bad shape" } });

function fakeModel(modelId: string, answer: () => Promise<unknown>) {
    return {
        specificationVersion: "v4",
        provider: "test.chat",
        modelId,
        supportedUrls: {},
        doGenerate: vi.fn(answer),
        doStream: vi.fn(answer)
    };
}

type Fake = ReturnType<typeof fakeModel>;

const step = (
    model: Fake,
    provider: string,
    extra: Partial<{
        keyId: string;
        free: boolean;
        reasoning: boolean;
        outputTokens: number;
        routeReasoning: "inherit" | "off" | "high";
        limits: Record<string, number | null>;
        coolingUntil: Date;
        coolingReason: string;
        spent: boolean;
        contextTokens: number;
    }> = {}
) => ({
    model: () => model as never,
    modelId: model.modelId,
    provider,
    free: extra.free ?? false,
    reasoning: extra.reasoning ?? true,
    outputTokens: extra.outputTokens,
    keyId: extra.keyId,
    limits: extra.limits as never,
    coolingUntil: extra.coolingUntil ?? null,
    coolingReason: extra.coolingReason ?? null,
    routeReasoning: extra.routeReasoning ?? ("inherit" as const),
    spent: extra.spent,
    contextTokens: extra.contextTokens
});

const params = { prompt: [], maxOutputTokens: 16_384, reasoning: "medium" } as never;
const webSearch = {
    prompt: [],
    tools: [{ type: "provider", id: "anthropic.web_search_20250305", name: "web_search", args: {} }]
} as never;

const noWait = { sleep: vi.fn(async () => undefined) };

function generate(middleware: ReturnType<typeof routeMiddleware>, call = params) {
    return middleware.wrapGenerate!({
        doGenerate: vi.fn(),
        doStream: vi.fn(),
        params: call,
        model: {} as never
    });
}

function stream(middleware: ReturnType<typeof routeMiddleware>, call = params) {
    return middleware.wrapStream!({
        doGenerate: vi.fn(),
        doStream: vi.fn(),
        params: call,
        model: {} as never
    });
}

/** A stream result from these parts. */
function streamOf(parts: unknown[]) {
    return {
        stream: new ReadableStream({
            start(controller) {
                for (const part of parts) controller.enqueue(part);
                controller.close();
            }
        })
    };
}

async function partsOf(result: { stream: ReadableStream<unknown> }) {
    const found: unknown[] = [];
    const reader = result.stream.getReader();
    for (;;) {
        const { value, done } = await reader.read();
        if (done) return found;
        found.push(value);
    }
}

describe("key rotation", () => {
    it("hands a refused key's call to the next key of the same provider", async () => {
        const first = fakeModel("llama", () => Promise.reject(GROQ_KEY));
        const second = fakeModel("llama", async () => "second key");
        const answered = vi.fn();
        const answer = await generate(
            routeMiddleware(
                [step(first, "groq", { keyId: "k1" }), step(second, "groq", { keyId: "k2" })],
                { onAnswered: answered, ...noWait }
            )
        );
        expect(answer).toBe("second key");
        expect(answered).toHaveBeenCalledWith(1, "key");
    });

    it("cools a refused key down on its row and puts it back once it answers", async () => {
        const first = fakeModel("llama", () => Promise.reject(GROQ_KEY));
        const second = fakeModel("llama", async () => "ok");
        await generate(
            routeMiddleware(
                [step(first, "groq", { keyId: "k1" }), step(second, "groq", { keyId: "k2" })],
                noWait
            )
        );
        await vi.waitFor(() => expect(db.updates.length).toBeGreaterThanOrEqual(2));
        const cooled = db.updates.find((update) => update.data.coolingReason === "key");
        expect(cooled?.where).toEqual({ id: "k1" });
        expect(cooled?.data.coolingUntil).toBeInstanceOf(Date);
        expect(coolingOf({ provider: "groq", model: "llama", keyId: "k1" }, false)?.kind).toBe(
            "key"
        );
        const used = db.updates.find((update) => (update.where as { id: string }).id === "k2");
        expect(used?.data.lastUsedAt).toBeInstanceOf(Date);
    });

    it("steps over a key that is cooling down, and asks it last rather than not at all", async () => {
        const cooled = fakeModel("llama", async () => "cooled");
        const ready = fakeModel("llama", () => Promise.reject(GROQ_KEY));
        const until = new Date(Date.now() + 60_000);
        const answer = await generate(
            routeMiddleware(
                [
                    step(cooled, "groq", { keyId: "k1", coolingUntil: until, coolingReason: "rate" }),
                    step(ready, "groq", { keyId: "k2" })
                ],
                noWait
            )
        );
        expect(ready.doGenerate).toHaveBeenCalledOnce();
        expect(answer).toBe("cooled");
    });

    it("asks a key with no credit for a free model only", async () => {
        const paid = fakeModel("deepseek-reasoner", () => Promise.reject(DEEPSEEK_BALANCE));
        const paidAgain = fakeModel("deepseek-chat", async () => "paid");
        const free = fakeModel("deepseek-free", async () => "free");
        const answer = await generate(
            routeMiddleware(
                [
                    step(paid, "deepseek", { keyId: "k1" }),
                    step(paidAgain, "deepseek", { keyId: "k1" }),
                    step(free, "deepseek", { keyId: "k1", free: true })
                ],
                noWait
            )
        );
        expect(paidAgain.doGenerate).not.toHaveBeenCalled();
        expect(answer).toBe("free");
    });

    it("passes a key's other free models over once a free one said it cannot pay", async () => {
        // OpenRouter answers 402 even for :free models on a negative balance
        // (https://openrouter.ai/docs/api-reference/limits).
        const owed = refusal(402, {
            error: { code: 402, message: "Your account or API key has insufficient credits." }
        });
        const freeA = fakeModel("a:free", () => Promise.reject(owed));
        const freeB = fakeModel("b:free", async () => "same key");
        const elsewhere = fakeModel("llama", async () => "elsewhere");
        const answer = await generate(
            routeMiddleware(
                [
                    step(freeA, "openrouter", { keyId: "k1", free: true }),
                    step(freeB, "openrouter", { keyId: "k1", free: true }),
                    step(elsewhere, "groq", { keyId: "k2" })
                ],
                noWait
            )
        );
        expect(freeB.doGenerate).not.toHaveBeenCalled();
        expect(answer).toBe("elsewhere");
    });

    it("does not wait on the last step for a free allowance that resets later than a wait", async () => {
        const reset = String(Date.now() + 10 * 60_000);
        const limited = refusal(
            429,
            { error: { code: 429, message: "Rate limit exceeded: free-models-per-day" } },
            { "x-ratelimit-limit": "50", "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }
        );
        const only = fakeModel("a:free", () => Promise.reject(limited));
        const sleep = vi.fn(async () => undefined);
        await expect(
            generate(
                routeMiddleware([step(only, "openrouter", { keyId: "k1", free: true })], { sleep })
            )
        ).rejects.toBeTruthy();
        expect(only.doGenerate).toHaveBeenCalledOnce();
        expect(sleep).not.toHaveBeenCalled();
    });
});

describe("across providers", () => {
    it("moves past a whole provider that is down", async () => {
        const down = refusal(500, { error: { message: "internal" } });
        const one = fakeModel("a", () => Promise.reject(down));
        const twoSame = fakeModel("b", async () => "same provider");
        const other = fakeModel("c", async () => "other provider");
        const answer = await generate(
            routeMiddleware(
                [
                    step(one, "groq", { keyId: "k1" }),
                    step(twoSame, "groq", { keyId: "k2" }),
                    step(other, "openrouter", { keyId: "k3" })
                ],
                noWait
            )
        );
        expect(twoSame.doGenerate).not.toHaveBeenCalled();
        expect(answer).toBe("other provider");
    });

    it("keeps the call as it was on its own provider and reserves another's own length", async () => {
        const own = fakeModel("qwen-32b", () => Promise.reject(GROQ_KEY));
        const other = fakeModel("openai/gpt-mini", async () => "other");
        await generate(
            routeMiddleware(
                [
                    step(own, "groq", { keyId: "k1" }),
                    step(other, "openrouter", { keyId: "k2", outputTokens: 4_000 })
                ],
                noWait
            )
        );
        expect(own.doGenerate).toHaveBeenCalledWith(
            expect.objectContaining({ maxOutputTokens: 16_384 })
        );
        expect(other.doGenerate).toHaveBeenCalledWith(
            expect.objectContaining({ maxOutputTokens: 4_000 })
        );
    });

    it("hands a turn with a provider-only tool to another provider, without that tool", async () => {
        const own = fakeModel("claude", () => Promise.reject(ANTHROPIC_OVERLOADED));
        const other = fakeModel("openai/gpt-mini", async () => "other");
        const polarisTool = { type: "function", name: "set_power", inputSchema: {} };
        const answer = await generate(
            routeMiddleware(
                [step(own, "anthropic", { keyId: "k1" }), step(other, "openrouter")],
                noWait
            ),
            {
                prompt: [],
                tools: [...(webSearch as { tools: unknown[] }).tools, polarisTool],
                toolChoice: { type: "auto" }
            } as never
        );
        expect(answer).toBe("other");
        // Polaris's own tools survive the hop exactly; the provider's search does not.
        expect(other.doGenerate).toHaveBeenCalledWith(
            expect.objectContaining({ tools: [polarisTool], toolChoice: { type: "auto" } })
        );
        expect(own.doGenerate).toHaveBeenCalledWith(
            expect.objectContaining({ tools: expect.arrayContaining([polarisTool]) })
        );
    });

    it("walks on past a fallback that is refused too", async () => {
        const first = fakeModel("a", () => Promise.reject(GROQ_KEY));
        const second = fakeModel("b", () => Promise.reject(GROQ_RATE));
        const third = fakeModel("c", async () => "third");
        const answer = await generate(
            routeMiddleware(
                [
                    step(first, "groq", { keyId: "k1" }),
                    step(second, "openrouter", { keyId: "k2" }),
                    step(third, "deepseek", { keyId: "k3" })
                ],
                noWait
            )
        );
        expect(answer).toBe("third");
    });

    it("surfaces a refusal another model would meet the same way", async () => {
        const first = fakeModel("a", () => Promise.reject(BAD_REQUEST));
        const second = fakeModel("b", async () => "b");
        const failure = await generate(
            routeMiddleware([step(first, "groq"), step(second, "openrouter")], noWait)
        ).catch((error: unknown) => error);
        expect(failure).toBe(BAD_REQUEST);
        expect(second.doGenerate).not.toHaveBeenCalled();
        expect(isRoutable(BAD_REQUEST)).toBe(false);
    });

    it("walks past a stand-in that refuses the call once the chosen model was rate limited", async () => {
        // The @polar mention in production: the chosen model answered 429, the
        // stand-in after it a 400, and the turn ended there with a third step
        // that would have answered.
        const first = fakeModel("a", () => Promise.reject(GROQ_RATE));
        const second = fakeModel("b", () => Promise.reject(BAD_REQUEST));
        const third = fakeModel("c", async () => "c");
        const middleware = routeMiddleware(
            [step(first, "mistral"), step(second, "mistral"), step(third, "openrouter")],
            noWait
        );
        expect(await generate(middleware)).toBe("c");
        expect(second.doGenerate).toHaveBeenCalledTimes(1);
    });

    it("ends on the earlier refusal when the stand-ins all refuse the call", async () => {
        const first = fakeModel("a", () => Promise.reject(GROQ_RATE));
        const second = fakeModel("b", () => Promise.reject(BAD_REQUEST));
        const failure = await generate(
            routeMiddleware([step(first, "mistral"), step(second, "mistral")], noWait)
        ).catch((error: unknown) => error);
        expect(failure).toBe(GROQ_RATE);
    });

    it("walks on when the step that answered is refused later in the turn", async () => {
        const first = fakeModel("a", async () => "a");
        // Refused again after the short wait it is given (`long-turns.test.ts`).
        first.doGenerate
            .mockResolvedValueOnce("a")
            .mockRejectedValueOnce(GROQ_RATE)
            .mockRejectedValueOnce(GROQ_RATE);
        const second = fakeModel("b", async () => "b");
        const middleware = routeMiddleware(
            [step(first, "groq", { keyId: "k1" }), step(second, "openrouter")],
            noWait
        );
        expect(await generate(middleware)).toBe("a");
        expect(await generate(middleware)).toBe("b");
        expect(await generate(middleware)).toBe("b");
        expect(first.doGenerate).toHaveBeenCalledTimes(3);
    });

    it("keeps the step that answered for the turn's later steps", async () => {
        const first = fakeModel("a", () => Promise.reject(GROQ_KEY));
        const second = fakeModel("b", async () => "b");
        const middleware = routeMiddleware(
            [step(first, "groq", { keyId: "k1" }), step(second, "openrouter")],
            noWait
        );
        await generate(middleware);
        await generate(middleware);
        expect(first.doGenerate).toHaveBeenCalledOnce();
        expect(second.doGenerate).toHaveBeenCalledTimes(2);
    });
});

describe("reasoning per step", () => {
    it("keeps the call's effort, forces a step's own, and sends none to a model that cannot", async () => {
        const forced = fakeModel("a", () => Promise.reject(GROQ_KEY));
        const off = fakeModel("b", () => Promise.reject(GROQ_KEY));
        const plain = fakeModel("c", async () => "c");
        await generate(
            routeMiddleware(
                [
                    step(forced, "groq", { keyId: "k1", routeReasoning: "high" }),
                    step(off, "groq", { keyId: "k2", routeReasoning: "off" }),
                    step(plain, "groq", { keyId: "k3", reasoning: false })
                ],
                noWait
            )
        );
        expect(forced.doGenerate).toHaveBeenCalledWith(
            expect.objectContaining({ reasoning: "high" })
        );
        expect(off.doGenerate).toHaveBeenCalledWith(expect.objectContaining({ reasoning: "none" }));
        expect(plain.doGenerate).toHaveBeenCalledWith(
            expect.objectContaining({ reasoning: undefined })
        );
    });
});

describe("retries", () => {
    it("retries the last step standing after the wait the provider asked for", async () => {
        const limited = refusal(
            429,
            { error: { code: "rate_limit_exceeded" } },
            { "retry-after": "2" }
        );
        const model = fakeModel("a", async () => "ok");
        model.doGenerate.mockRejectedValueOnce(limited);
        const sleep = vi.fn(async () => undefined);
        const answer = await generate(routeMiddleware([step(model, "groq")], { sleep }));
        expect(answer).toBe("ok");
        expect(sleep).toHaveBeenCalledOnce();
        expect((sleep.mock.calls[0] as unknown as [number])[0]).toBeGreaterThanOrEqual(2_000);
    });

    it("moves on at once instead of waiting when another step fits", async () => {
        const first = fakeModel("a", () => Promise.reject(GROQ_RATE));
        const second = fakeModel("b", async () => "b");
        const sleep = vi.fn(async () => undefined);
        await generate(routeMiddleware([step(first, "groq"), step(second, "openrouter")], { sleep }));
        expect(sleep).not.toHaveBeenCalled();
        expect(first.doGenerate).toHaveBeenCalledOnce();
    });

    it("gives up after its retries, with the provider's refusal", async () => {
        const model = fakeModel("a", () => Promise.reject(ANTHROPIC_OVERLOADED));
        const failure = await generate(routeMiddleware([step(model, "anthropic")], noWait)).catch(
            (error: unknown) => error
        );
        expect(failure).toBe(ANTHROPIC_OVERLOADED);
        expect(model.doGenerate).toHaveBeenCalledTimes(4);
    });

    it("does not wait longer than a chat can hold open", async () => {
        const later = refusal(429, { error: { code: "rate_limit_exceeded" } }, { "retry-after": "600" });
        const model = fakeModel("a", () => Promise.reject(later));
        const sleep = vi.fn(async () => undefined);
        await generate(routeMiddleware([step(model, "groq")], { sleep })).catch(() => undefined);
        expect(sleep).not.toHaveBeenCalled();
    });

    it("doubles its wait, with a little jitter", () => {
        expect(backoffMs(1, null, () => 0)).toBe(1_000);
        expect(backoffMs(3, null, () => 0)).toBe(4_000);
        expect(backoffMs(10, null, () => 0)).toBe(20_000);
        expect(backoffMs(1, 7_000, () => 0)).toBe(7_000);
    });
});

describe("a model picked by hand that is busy", () => {
    const BEDROCK_THROTTLED = refusal(
        429,
        { message: "Too many requests, please wait before trying again." },
        {
            "x-amzn-errortype": "ThrottlingException:http://internal.amazon.com/",
            "retry-after": "3"
        }
    );
    const busyOnly = (model: Fake, provider: string) => ({
        ...step(model, provider),
        onlyAfter: TRANSIENT_KINDS
    });

    it("retries after the wait the provider asked for, then answers on the picked model", async () => {
        const picked = fakeModel("claude", async () => "picked");
        picked.doGenerate.mockRejectedValueOnce(BEDROCK_THROTTLED);
        const stand = fakeModel("other", async () => "other");
        const sleep = vi.fn(async () => undefined);
        const middleware = routeMiddleware(
            [step(picked, "bedrock"), busyOnly(stand, "openrouter")],
            { sleep }
        );
        expect(await generate(middleware)).toBe("picked");
        expect((sleep.mock.calls[0] as unknown as [number])[0]).toBeGreaterThanOrEqual(3_000);
        expect(stand.doGenerate).not.toHaveBeenCalled();
    });

    it("hands the call to the stand-in once its retries are spent, having waited first", async () => {
        const picked = fakeModel("claude", () => Promise.reject(BEDROCK_THROTTLED));
        const stand = fakeModel("other", async () => "other");
        const sleep = vi.fn(async () => undefined);
        const middleware = routeMiddleware(
            [step(picked, "bedrock"), busyOnly(stand, "openrouter")],
            { sleep }
        );
        expect(await generate(middleware)).toBe("other");
        expect(picked.doGenerate).toHaveBeenCalledTimes(RETRY.times + 1);
        expect(sleep).toHaveBeenCalledTimes(RETRY.times);
    });

    it("hands on after an overload too", async () => {
        const picked = fakeModel("claude", () => Promise.reject(ANTHROPIC_OVERLOADED));
        const stand = fakeModel("other", async () => "other");
        expect(
            await generate(
                routeMiddleware([step(picked, "anthropic"), busyOnly(stand, "openrouter")], noWait)
            )
        ).toBe("other");
    });

    it("does not hand a refused key or an empty account on: the pick answers or the turn says why", async () => {
        for (const refused of [GROQ_KEY, DEEPSEEK_BALANCE]) {
            const picked = fakeModel("claude", () => Promise.reject(refused));
            const stand = fakeModel("other", async () => "other");
            const failure = await generate(
                routeMiddleware([step(picked, "bedrock"), busyOnly(stand, "openrouter")], noWait)
            ).catch((error: unknown) => error);
            expect(failure).toBe(refused);
            expect(stand.doGenerate).not.toHaveBeenCalled();
        }
    });
});

describe("a key's own allowance", () => {
    it("steps over a key at its calls-a-minute limit to the next one", async () => {
        const first = fakeModel("a", async () => "first");
        const second = fakeModel("a", async () => "second");
        const middleware = () =>
            routeMiddleware(
                [
                    step(first, "groq", { keyId: "k1", limits: { requestsPerMinute: 1, concurrency: null } }),
                    step(second, "groq", { keyId: "k2" })
                ],
                noWait
            );
        expect(await generate(middleware())).toBe("first");
        expect(await generate(middleware())).toBe("second");
    });

    it("refuses at once on a key that spent its day, as a rate limit", async () => {
        const model = fakeModel("a", async () => "never");
        const failure = await generate(
            routeMiddleware([step(model, "groq", { keyId: "k1", spent: true })], noWait)
        ).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(NoRouteError);
        expect(classifyProviderFailure(failure).kind).toBe("rate");
        expect(model.doGenerate).not.toHaveBeenCalled();
    });
});

describe("streams", () => {
    it("routes past a stream that fails before it says anything", async () => {
        const failing = fakeModel("a", async () =>
            streamOf([{ type: "stream-start", warnings: [] }, { type: "error", error: ANTHROPIC_OVERLOADED }])
        );
        const working = fakeModel("b", async () =>
            streamOf([
                { type: "stream-start", warnings: [] },
                { type: "text-delta", id: "1", delta: "hi" },
                { type: "finish", finishReason: "stop", usage: {} }
            ])
        );
        const result = (await stream(
            routeMiddleware([step(failing, "anthropic"), step(working, "openrouter")], noWait)
        )) as { stream: ReadableStream<unknown> };
        const parts = (await partsOf(result)) as Array<{ type: string }>;
        expect(parts.map((part) => part.type)).toEqual(["stream-start", "text-delta", "finish"]);
    });

    it("hands a stream back whole once it has said something, and frees its slot at the end", async () => {
        const release = vi.fn();
        const held = await heldStream(
            streamOf([
                { type: "response-metadata" },
                { type: "text-delta", id: "1", delta: "a" },
                { type: "error", error: new Error("late") }
            ]) as never,
            release
        );
        const parts = (await partsOf(held as never)) as Array<{ type: string }>;
        expect(parts.map((part) => part.type)).toEqual(["response-metadata", "text-delta", "error"]);
        expect(release).toHaveBeenCalledOnce();
    });
});

describe("a window that cannot hold the tool list", () => {
    // About 5,000 tokens of tools: Polaris's own tool list is the bulk of a turn.
    const bigTools = {
        prompt: [{ role: "user", content: [{ type: "text", text: "Turn the lamp off" }] }],
        tools: [{ type: "function", name: "set_power", description: "x".repeat(20_000), inputSchema: {} }]
    } as never;

    it("counts the messages and the tools a call sends", () => {
        expect(callTokens(bigTools)).toBeGreaterThan(5_000);
        expect(callTokens({ prompt: [], tools: [] } as never)).toBe(0);
    });

    it("passes over a model Polar chose whose window is too small, to one that holds the call", async () => {
        const small = fakeModel("llama-8b", async () => "small");
        const large = fakeModel("llama-70b", async () => "large");
        const answer = await generate(
            routeMiddleware(
                [
                    step(small, "groq", { contextTokens: 4_096 }),
                    step(large, "openrouter", { contextTokens: 128_000 })
                ],
                { ...noWait, firstYields: true }
            ),
            bigTools
        );
        expect(answer).toBe("large");
        expect(small.doGenerate).not.toHaveBeenCalled();
        expect(large.doGenerate).toHaveBeenCalledWith(
            expect.objectContaining({ tools: (bigTools as { tools: unknown[] }).tools })
        );
    });

    it("always asks a model picked by hand, whatever its window", async () => {
        const small = fakeModel("llama-8b", async () => "small");
        const large = fakeModel("llama-70b", async () => "large");
        const answer = await generate(
            routeMiddleware(
                [
                    step(small, "groq", { contextTokens: 4_096 }),
                    step(large, "openrouter", { contextTokens: 128_000 })
                ],
                noWait
            ),
            bigTools
        );
        expect(answer).toBe("small");
    });

    it("asks the largest model anyway when none holds the call, for the provider's own answer", async () => {
        const tiny = fakeModel("tiny", async () => "tiny");
        const small = fakeModel("small", async () => "small");
        const answer = await generate(
            routeMiddleware(
                [
                    step(tiny, "groq", { contextTokens: 1_024 }),
                    step(small, "mistral", { contextTokens: 4_096 })
                ],
                { ...noWait, firstYields: true }
            ),
            bigTools
        );
        expect(answer).toBe("small");
        expect(tiny.doGenerate).not.toHaveBeenCalled();
    });
});

// Recorded from an OpenAI-compatible provider (ERNIE free via a gateway): it
// thinks in `reasoning_content` and ends with no `content` and no tool call.
const REASONING_ONLY = [
    { type: "stream-start", warnings: [] },
    { type: "reasoning-start", id: "reasoning-0" },
    { type: "reasoning-delta", id: "reasoning-0", delta: "The user wants the dehumidifier off." },
    { type: "reasoning-end", id: "reasoning-0" },
    { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} }
];
// OpenRouter's mid-stream error after a 200: the status is a number in `code`.
const OPENROUTER_MID_STREAM = { code: 502, message: "Provider returned error" };

describe("a turn that says nothing, or breaks for no named reason", () => {
    it("routes past a model that only reasoned and answered nothing", async () => {
        const silent = fakeModel("ernie", async () => streamOf(REASONING_ONLY));
        const other = fakeModel("other", async () =>
            streamOf([
                { type: "text-start", id: "t" },
                { type: "text-delta", id: "t", delta: "Hecho." },
                { type: "text-end", id: "t" },
                { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} }
            ])
        );
        const onAnswered = vi.fn();
        const result = await stream(
            routeMiddleware([step(silent, "baidu"), step(other, "groq")], { ...noWait, onAnswered })
        );
        const parts = (await partsOf(result as never)) as Array<{ type: string; delta?: string }>;
        expect(parts.some((part) => part.delta === "Hecho.")).toBe(true);
        expect(onAnswered).toHaveBeenCalledWith(1, "other");
    });

    it("keeps a reasoning answer whole once text follows it", async () => {
        const thinker = fakeModel("r1", async () =>
            streamOf([
                ...REASONING_ONLY.slice(0, 4),
                { type: "text-start", id: "t" },
                { type: "text-delta", id: "t", delta: "¿Algo más?" },
                { type: "text-end", id: "t" },
                REASONING_ONLY[4]
            ])
        );
        const result = await stream(routeMiddleware([step(thinker, "deepseek")], noWait));
        const parts = (await partsOf(result as never)) as Array<{ type: string; delta?: string }>;
        expect(parts.map((part) => part.type)).toContain("reasoning-delta");
        // The text is passed on exactly as the provider sent it: no "¿" lost.
        expect(parts.find((part) => part.type === "text-delta")?.delta).toBe("¿Algo más?");
    });

    it("reads OpenRouter's numeric code as the status it is", () => {
        expect(isRoutable(OPENROUTER_MID_STREAM)).toBe(true);
    });

    it("asks once more, then moves on, on a failure nothing explains", async () => {
        const flaky = fakeModel("nemo", async () => streamOf([{ type: "error", error: { message: "?" } }]));
        const other = fakeModel("other", async () =>
            streamOf([
                { type: "text-delta", id: "t", delta: "ok" },
                { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} }
            ])
        );
        await stream(routeMiddleware([step(flaky, "openrouter"), step(other, "groq")], noWait));
        expect(flaky.doStream).toHaveBeenCalledTimes(2);
        expect(other.doStream).toHaveBeenCalledTimes(1);
    });

    it("keeps a tool loop going on the next model when the one answering breaks mid-turn", async () => {
        let calls = 0;
        const first = fakeModel("nemo", async () =>
            ++calls === 1
                ? streamOf([
                      { type: "tool-call", toolCallId: "c1", toolName: "places_devices", input: "{}" },
                      { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: {} }
                  ])
                : streamOf([{ type: "error", error: OPENROUTER_MID_STREAM }])
        );
        const second = fakeModel("other", async () =>
            streamOf([
                { type: "text-delta", id: "t", delta: "Apagado." },
                { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} }
            ])
        );
        const middleware = routeMiddleware([step(first, "openrouter"), step(second, "groq")], noWait);
        await partsOf((await stream(middleware)) as never);
        const parts = (await partsOf((await stream(middleware)) as never)) as Array<{ delta?: string }>;
        expect(parts.some((part) => part.delta === "Apagado.")).toBe(true);
    });
});

describe("a refusal that does not pass by itself", () => {
    const GROQ_NO_MODEL = refusal(404, {
        error: {
            message: "The model `qwen/qwen3.6-27b` does not exist or you do not have access to it.",
            type: "invalid_request_error",
            code: "model_not_found"
        }
    });

    it("is not asked again by a later call of the same turn", async () => {
        const gone = fakeModel("qwen", () => Promise.reject(GROQ_NO_MODEL));
        const spentKey = fakeModel("deepseek-chat", () => Promise.reject(DEEPSEEK_BALANCE));
        // Answers the round before the tool call, then is rate limited.
        let rounds = 0;
        const answers = fakeModel("llama", () =>
            rounds++ === 0 ? Promise.resolve("answer") : Promise.reject(GROQ_RATE)
        );
        const middleware = routeMiddleware(
            [
                step(gone, "groq", { keyId: "k1" }),
                step(spentKey, "deepseek", { keyId: "k2" }),
                step(answers, "mistral", { keyId: "k3" })
            ],
            noWait
        );
        // The round before a tool call, then the round after it.
        expect(await generate(middleware)).toBe("answer");
        await expect(generate(middleware)).rejects.toBe(GROQ_RATE);
        expect(gone.doGenerate).toHaveBeenCalledOnce();
        expect(spentKey.doGenerate).toHaveBeenCalledOnce();
    });

    it("throws the turn's own refusal when a later call finds every step settled out", async () => {
        const refused = fakeModel("llama", () => Promise.reject(GROQ_KEY));
        const middleware = routeMiddleware([step(refused, "groq", { keyId: "k1" })], noWait);
        await expect(generate(middleware)).rejects.toBe(GROQ_KEY);
        await expect(generate(middleware)).rejects.toBe(GROQ_KEY);
        expect(refused.doGenerate).toHaveBeenCalledOnce();
    });
});

describe("a call too long for a model's window", () => {
    const OVERFLOW = refusal(400, {
        message:
            "This model's maximum context length is 32768 tokens. However, your prompt contains 123232 input tokens.",
        type: "BadRequestError",
        param: "input_tokens"
    });
    const long = {
        prompt: [{ role: "user", content: [{ type: "text", text: "x".repeat(40_000) }] }]
    } as never;

    it("goes to a model with a larger window instead of ending the turn", async () => {
        const small = fakeModel("qwen", () => Promise.reject(OVERFLOW));
        const large = fakeModel("large", async () => "answered");
        const answer = await generate(
            routeMiddleware([step(small, "mistral"), step(large, "other")], noWait),
            long
        );
        expect(answer).toBe("answered");
        expect(coolingOf({ provider: "mistral", model: "qwen" }, false)).toBeNull();
    });

    it("skips that model for the rest of the turn, and asks it again on the next turn", async () => {
        const small = fakeModel("qwen", () => Promise.reject(OVERFLOW));
        const large = fakeModel("large", async () => "answered");
        const middleware = routeMiddleware([step(small, "mistral"), step(large, "other")], noWait);
        await generate(middleware, long);
        await generate(middleware, long);
        expect(small.doGenerate).toHaveBeenCalledOnce();
        small.doGenerate.mockImplementation(async () => "short");
        const next = routeMiddleware([step(small, "mistral"), step(large, "other")], noWait);
        expect(await generate(next, params)).toBe("short");
    });
});
