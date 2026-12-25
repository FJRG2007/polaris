/**
 * A ChatGPT plan account out of its window: it is cooled until the reset the
 * refusal names, the next account answers, and with none left the error says
 * when the limit resets.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    updates: [] as Array<{ where: { id: string }; data: Record<string, unknown> }>
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            updateMany: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
                db.updates.push(args);
                return { count: 1 };
            })
        }
    }
}));

const { routeMiddleware } = await import("@/lib/polar/router/chain");
const { resetRouteHealth } = await import("@/lib/polar/router/health");
const { resetKeyAdmission } = await import("@/lib/polar/router/limits");
const { providerError } = await import("@/lib/polar/compat/errors");

beforeEach(() => {
    db.updates.length = 0;
    resetRouteHealth();
    resetKeyAdmission();
});

const RESET = Math.floor(Date.now() / 1000) + 4_760;

const limitReached = () =>
    Object.assign(new Error("refused"), {
        statusCode: 429,
        responseBody: JSON.stringify({
            error: {
                type: "usage_limit_reached",
                plan_type: "team",
                resets_at: RESET,
                limit_window_minutes: 300,
                resets_in_seconds: 4_760
            }
        })
    });

const account = (id: string, answer: () => Promise<unknown>) => {
    const doGenerate = vi.fn(answer);
    const model = { specificationVersion: "v4", provider: "test", modelId: "gpt", doGenerate };
    return {
        doGenerate,
        step: {
            model: () => model as never,
            modelId: "gpt",
            provider: `chatgpt-plan.${id}`,
            free: false,
            reasoning: true,
            outputTokens: undefined,
            keyId: id,
            coolingUntil: null,
            coolingReason: null,
            routeReasoning: "inherit" as const
        }
    };
};

const run = (...accounts: ReturnType<typeof account>[]) =>
    routeMiddleware(
        accounts.map((entry) => entry.step),
        { sleep: vi.fn(async () => undefined) }
    ).wrapGenerate!({
        doGenerate: vi.fn(),
        doStream: vi.fn(),
        params: { prompt: [] } as never,
        model: {} as never
    });

const answers = async () => ({ content: [] });
const refuses = async () => {
    throw limitReached();
};

describe("a plan account at its usage limit", () => {
    it("cools until the named reset, hands the call on, and is not asked again", async () => {
        const first = account("a", refuses);
        const second = account("b", answers);
        await run(first, second);
        await run(first, second);
        expect(first.doGenerate).toHaveBeenCalledTimes(1);
        expect(second.doGenerate).toHaveBeenCalledTimes(2);
        const cooled = db.updates.find((update) => update.data.coolingReason !== undefined)!;
        expect(cooled.where.id).toBe("a");
        expect(cooled.data).toEqual({ coolingUntil: new Date(RESET * 1000), coolingReason: "rate" });
    });

    it("names the reset when no account is left, without asking a cooling one", async () => {
        const only = account("a", refuses);
        const said = `ChatGPT plan limit reached, resets at ${new Date(RESET * 1000).toISOString()}.`;
        for (let call = 0; call < 2; call++) {
            const error = await Promise.resolve(run(only)).catch((thrown: unknown) => thrown);
            expect(providerError(error)).toMatchObject({ type: "rate_limit_error", message: said });
        }
        expect(only.doGenerate).toHaveBeenCalledTimes(1);
    });
});

describe("a plan account out of credits", () => {
    it("is written on its account with its reason, and the next one answers", async () => {
        const broke = account("broke-1", async () => {
            throw Object.assign(new Error("refused"), {
                statusCode: 429,
                responseBody: JSON.stringify({
                    error: { message: "Your workspace is out of credits. Add credits to continue." }
                })
            });
        });
        const next = account("ready-1", async () => ({ content: [], warnings: [] }));
        const wrap = routeMiddleware([broke.step, next.step]).wrapGenerate!;
        await wrap({ params: { prompt: [] } } as never);

        expect(next.doGenerate).toHaveBeenCalledTimes(1);
        const written = db.updates.find((update) => update.data.coolingReason === "spent");
        expect(written?.where.id).toBe("broke-1");
        expect((written!.data.coolingUntil as Date).getTime()).toBeGreaterThan(Date.now() + 3_500_000);
    });

    it("is not asked again while it cools down", async () => {
        const broke = account("broke-2", async () => ({ content: [], warnings: [] }));
        Object.assign(broke.step, { coolingUntil: new Date(Date.now() + 60_000), coolingReason: "spent" });
        const next = account("ready-2", async () => ({ content: [], warnings: [] }));
        await routeMiddleware([broke.step, next.step]).wrapGenerate!({ params: { prompt: [] } } as never);

        expect(broke.doGenerate).not.toHaveBeenCalled();
        expect(next.doGenerate).toHaveBeenCalledTimes(1);
    });
});
