/**
 * A connected ChatGPT plan lists its models through Codex's own `/models`
 * endpoint, before any session has reported them. Only the listed ones, best
 * priority first; a lapsed token or a failure is an empty list, never an error.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const secret = vi.hoisted(() => ({ value: null as string | null }));

vi.mock("@/lib/agents/model-keys", () => ({
    signinSecretFor: vi.fn(async () => secret.value)
}));

import { chatgptPlanModels, parsePlanModels, planCredential } from "@/lib/agents/plan-models";

const authFile = (tokens: Record<string, unknown>) =>
    Buffer.from(JSON.stringify({ OPENAI_API_KEY: null, tokens })).toString("base64");

const ANSWER = {
    models: [
        { slug: "model-b", display_name: "Model B", visibility: "list", priority: 5 },
        { slug: "model-hidden", display_name: "Hidden", visibility: "hide", priority: 1 },
        { slug: "model-a", display_name: "Model A", visibility: "list", priority: 2 },
        { slug: "model-a", display_name: "Model A again", visibility: "list", priority: 3 },
        { slug: "model-c", visibility: "list" },
        { visibility: "list", priority: 0 }
    ]
};

describe("parsePlanModels", () => {
    it("keeps listed models, deduplicated, best priority first, under openai", () => {
        expect(parsePlanModels(ANSWER)).toEqual([
            { id: "model-a", name: "Model A", provider: "openai" },
            { id: "model-b", name: "Model B", provider: "openai" },
            { id: "model-c", name: "model-c", provider: "openai" }
        ]);
    });

    it("answers an empty list to anything that is not a model list", () => {
        expect(parsePlanModels(null)).toEqual([]);
        expect(parsePlanModels({ models: "no" })).toEqual([]);
        expect(parsePlanModels({})).toEqual([]);
    });
});

describe("planCredential", () => {
    it("reads the access token and account id of a stored sign-in", () => {
        expect(planCredential(authFile({ access_token: "tok", account_id: "acc" }))).toEqual({
            token: "tok",
            accountId: "acc"
        });
        expect(planCredential(authFile({ access_token: "tok" }))).toEqual({ token: "tok", accountId: null });
    });

    it("is null for a sign-in without a token or that does not decode", () => {
        expect(planCredential(authFile({}))).toBeNull();
        expect(planCredential("not base64 json")).toBeNull();
    });
});

describe("chatgptPlanModels", () => {
    beforeEach(() => {
        secret.value = null;
    });

    it("asks Codex's endpoint with the plan's token and account", async () => {
        secret.value = authFile({ access_token: "tok-ask", account_id: "acc-1" });
        const request = vi.fn(async () => ({ status: 200, json: ANSWER }));
        const models = await chatgptPlanModels("user-1", request, 0);
        expect(models.map((model) => model.id)).toEqual(["model-a", "model-b", "model-c"]);
        const [url, init] = request.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
        expect(url).toMatch(/^https:\/\/chatgpt\.com\/backend-api\/codex\/models\?client_version=\d+\.\d+\.\d+$/);
        expect(init.headers.authorization).toBe("Bearer tok-ask");
        expect(init.headers["chatgpt-account-id"]).toBe("acc-1");
    });

    it("asks nothing without a connected plan", async () => {
        const request = vi.fn(async () => ({ status: 200, json: ANSWER }));
        expect(await chatgptPlanModels("user-1", request, 0)).toEqual([]);
        expect(request).not.toHaveBeenCalled();
    });

    it("is empty on a lapsed token or a failed request, and does not throw", async () => {
        secret.value = authFile({ access_token: "tok-401" });
        expect(await chatgptPlanModels("u", vi.fn(async () => ({ status: 401, json: {} })), 0)).toEqual([]);
        secret.value = authFile({ access_token: "tok-boom" });
        expect(
            await chatgptPlanModels(
                "u",
                vi.fn(async () => {
                    throw new Error("down");
                }),
                0
            )
        ).toEqual([]);
    });

    it("answers from memory for a few minutes, and a miss is retried sooner", async () => {
        secret.value = authFile({ access_token: "tok-cache" });
        const request = vi.fn(async () => ({ status: 200, json: ANSWER }));
        await chatgptPlanModels("u", request, 1_000);
        await chatgptPlanModels("u", request, 1_000 + 60_000);
        expect(request).toHaveBeenCalledTimes(1);
        await chatgptPlanModels("u", request, 1_000 + 6 * 60_000);
        expect(request).toHaveBeenCalledTimes(2);

        secret.value = authFile({ access_token: "tok-miss" });
        const failing = vi.fn(async () => ({ status: 500, json: {} }));
        await chatgptPlanModels("u", failing, 0);
        await chatgptPlanModels("u", failing, 30_000);
        expect(failing).toHaveBeenCalledTimes(1);
        await chatgptPlanModels("u", failing, 61_000);
        expect(failing).toHaveBeenCalledTimes(2);
    });
});
