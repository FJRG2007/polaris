/**
 * A turn that is already under way: the model that answered its first call is
 * refused by a later one. The turn waits a moment for the model it is on, moves
 * on when that does not help, and never ends on a refusal that a wait, another
 * key or a larger window would have got past.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({
    prisma: { userModelKey: { updateMany: vi.fn(async () => ({ count: 1 })) } }
}));

const { routeMiddleware, STANDING_WAIT_MS } = await import("@/lib/polar/router/chain");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const { resetKeyAdmission } = await import("@/lib/polar/router/limits");

beforeEach(() => {
    vi.useRealTimers();
    resetRouteHealth();
    resetKeyAdmission();
});

const refusal = (status: number, body: unknown, headers?: Record<string, string>) =>
    Object.assign(new Error("refused"), {
        statusCode: status,
        responseBody: JSON.stringify(body),
        ...(headers ? { responseHeaders: headers } : {})
    });

const RATE = refusal(429, {
    error: { message: "Rate limit reached", code: "rate_limit_exceeded" }
});
const RATE_LONG = refusal(
    429,
    { error: { message: "Rate limit reached", code: "rate_limit_exceeded" } },
    { "retry-after": "15" }
);
const OVERFLOW = refusal(400, {
    error: {
        message:
            "This model's maximum context length is 32768 tokens. Your prompt contains 40000 input tokens."
    }
});

/** A model that answers a script of answers and refusals, then its own name. */
function scripted(name: string, script: Array<"ok" | Error>) {
    let at = 0;
    const doGenerate = vi.fn(async () => {
        const next = script[at++] ?? "ok";
        if (next instanceof Error) throw next;
        return name;
    });
    return { specificationVersion: "v4", provider: "test", modelId: name, doGenerate };
}

const step = (
    model: ReturnType<typeof scripted>,
    provider: string,
    extra: Record<string, unknown> = {}
) =>
    ({
        model: () => model as never,
        modelId: model.modelId,
        provider,
        free: false,
        reasoning: true,
        keyId: `${provider}-${model.modelId}`,
        coolingUntil: null,
        coolingReason: null,
        routeReasoning: "inherit" as const,
        ...extra
    }) as never;

const params = { prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }] } as never;

const ask = (middleware: ReturnType<typeof routeMiddleware>) =>
    middleware.wrapGenerate!({
        doGenerate: vi.fn(),
        doStream: vi.fn(),
        params,
        model: {} as never
    });

describe("a later call of a turn", () => {
    it("waits and asks again when the only model is rate limited halfway", async () => {
        const only = scripted("a", ["ok", RATE, RATE]);
        const sleep = vi.fn(async () => undefined);
        const middleware = routeMiddleware([step(only, "groq")], { sleep });
        await ask(middleware);
        expect(await ask(middleware)).toBe("a");
        expect(only.doGenerate).toHaveBeenCalledTimes(4);
        expect(sleep).toHaveBeenCalledTimes(2);
    });

    it("stays on its model over a short limit, so the conversation is not paid for again elsewhere", async () => {
        const first = scripted("a", ["ok", RATE]);
        const other = scripted("b", []);
        const sleep = vi.fn(async () => undefined);
        const middleware = routeMiddleware([step(first, "groq"), step(other, "mistral")], {
            sleep
        });
        await ask(middleware);
        expect(await ask(middleware)).toBe("a");
        expect(other.doGenerate).not.toHaveBeenCalled();
        expect((sleep.mock.calls[0] as unknown as [number])[0]).toBeLessThanOrEqual(
            STANDING_WAIT_MS
        );
    });

    it("moves on at once when the wait asked for is long and another model fits", async () => {
        const first = scripted("a", ["ok", RATE_LONG]);
        const other = scripted("b", []);
        const sleep = vi.fn(async () => undefined);
        const middleware = routeMiddleware([step(first, "groq"), step(other, "mistral")], {
            sleep
        });
        await ask(middleware);
        expect(await ask(middleware)).toBe("b");
        expect(sleep).not.toHaveBeenCalled();
    });

    it("goes to a model with a larger window once the conversation outgrows its own", async () => {
        const small = scripted("small", ["ok", OVERFLOW]);
        const large = scripted("large", []);
        const middleware = routeMiddleware([step(small, "groq"), step(large, "mistral")], {
            sleep: vi.fn(async () => undefined)
        });
        await ask(middleware);
        expect(await ask(middleware)).toBe("large");
    });

    it("says the conversation is too long, in the provider's words, when no model is larger", async () => {
        const small = scripted("small", ["ok", OVERFLOW]);
        const middleware = routeMiddleware([step(small, "groq")], {
            sleep: vi.fn(async () => undefined)
        });
        await ask(middleware);
        await expect(ask(middleware)).rejects.toBe(OVERFLOW);
    });

    it("waits for a key's own calls-a-minute limit instead of ending the turn", async () => {
        vi.useFakeTimers({ now: 1_000_000 });
        const only = scripted("a", []);
        const sleep = vi.fn(async (ms: number) => void vi.setSystemTime(Date.now() + ms));
        const middleware = routeMiddleware(
            [step(only, "groq", { limits: { requestsPerMinute: 1, concurrency: null } })],
            { sleep }
        );
        await ask(middleware);
        expect(await ask(middleware)).toBe("a");
        expect(sleep).toHaveBeenCalled();
    });
});
