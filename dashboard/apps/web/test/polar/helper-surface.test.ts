/**
 * A small job's model is resolved as the router's "helper" surface, whether it
 * is the person's pick or Automatic's fastest, so its calls are counted apart
 * from the chat's own in the routing statistics.
 */

import { describe, expect, it, vi } from "vitest";

const calls: unknown[][] = [];

vi.mock("@/lib/polar/models", () => ({
    resolvePolarModel: async (...args: unknown[]) => {
        calls.push(args);
        return "no_key";
    },
    withStandIn: (helper: unknown) => helper
}));
vi.mock("@/lib/polar/automatic", () => ({ PLAIN_TURN: {} }));
vi.mock("@/lib/polar/shared", async (actual) => ({
    ...(await actual<Record<string, unknown>>()),
    automaticChoice: (intelligence: string) => ({ kind: "language", intelligence })
}));

const { polarHelperModel } = await import("@/lib/polar/helper-model");

describe("a helper's route", () => {
    it("asks the router as the helper surface for the pick and for Automatic", async () => {
        const chat = { option: { provider: "groq", model: "llama" } } as never;
        const helper = await polarHelperModel("u1", chat, { provider: "groq", model: "small" } as never);
        // Neither resolved, so the chat's own model does the job.
        expect(helper.source).toBe("chat");
        expect(calls).toHaveLength(2);
        for (const call of calls) expect(call[4]).toEqual({ ask: { surface: "helper" } });
    });
});
