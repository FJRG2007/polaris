/**
 * Polar Chat on a ChatGPT plan: the request goes to Codex's backend with the
 * plan's token and account, the system prompt in `instructions`, nothing
 * stored, and a streamed answer comes back as the turn's reply. Only the
 * network is replaced.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { streamText, type LanguageModel } from "ai";

const state = vi.hoisted(() => ({
    secret: null as string | null,
    calls: [] as { url: string; headers: Headers; body: Record<string, unknown> }[],
    status: 200,
    renewal: ""
}));

vi.mock("@/lib/agents/model-keys", () => ({
    signinRowFor: vi.fn(async () =>
        state.secret ? { id: "row-1", provider: "codex", config: "{}", secret: state.secret, cipher: new Uint8Array([1]), expired: false } : null
    ),
    rewriteSigninSecret: vi.fn(async () => true),
    flagSigninExpired: vi.fn(async () => undefined)
}));

vi.mock("@/lib/agents/provider-login-http", () => ({
    loginRequest: vi.fn(async () => ({ status: 200, json: { access_token: state.renewal, refresh_token: "r-2" } }))
}));

const sse = (events: object[]) =>
    events.map((event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join("");

const REPLY = sse([
    { type: "response.created", response: { id: "resp_1", created_at: 1, model: "gpt-plan" } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", content: [] } },
    { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "hola" },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "hola" }] } },
    { type: "response.completed", response: { id: "resp_1", usage: { input_tokens: 3, output_tokens: 1 } } }
]);

vi.mock("@/lib/safe-fetch", () => ({
    configuredFetch: () => async (input: RequestInfo | URL, init?: RequestInit) => {
        state.calls.push({
            url: String(input),
            headers: new Headers(init?.headers),
            body: JSON.parse(String(init?.body ?? "{}"))
        });
        return new Response(state.status === 200 ? REPLY : "{}", {
            status: state.status,
            headers: { "content-type": state.status === 200 ? "text/event-stream" : "application/json" }
        });
    }
}));

import { chatgptPlanLanguageModel, chatgptPlanProvider, codexRequestBody, CHATGPT_PLAN_PROVIDER } from "@/lib/polar/chatgpt-plan/model";

const authFile = (tokens: Record<string, unknown>) => Buffer.from(JSON.stringify({ tokens })).toString("base64");

/** One streamed call straight on the model: a refusal rejects with its status. */
const askOnce = (model: LanguageModel) =>
    (model as unknown as { doStream: (options: unknown) => Promise<unknown> }).doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }]
    });

beforeEach(() => {
    state.secret = authFile({ access_token: "plan-token", account_id: "acct-9" });
    state.calls = [];
    state.status = 200;
});

describe("chatgptPlanProvider", () => {
    it("lists the plan's models under its own provider, paid by the person's plan", () => {
        const provider = chatgptPlanProvider(
            { id: "row-1", label: "ChatGPT Team - Work" },
            [{ id: "gpt-plan", name: "GPT Plan", provider: "openai" }],
            "note"
        );
        expect(provider.provider).toBe(`${CHATGPT_PLAN_PROVIDER}.row-1`);
        expect(provider.name).toBe("ChatGPT Team - Work");
        expect(provider.payers).toEqual(["own"]);
        expect(provider.note).toBe("note");
        expect(provider.models.map((model) => [model.provider, model.model, model.name])).toEqual([[`${CHATGPT_PLAN_PROVIDER}.row-1`, "gpt-plan", "GPT Plan"]]);
    });
});

describe("codexRequestBody", () => {
    it("moves the system prompt to instructions, stores nothing, and drops what the backend refuses", () => {
        const out = JSON.parse(
            codexRequestBody(
                JSON.stringify({
                    model: "m",
                    max_output_tokens: 10,
                    temperature: 0.2,
                    input: [
                        { role: "system", content: "Be brief." },
                        { role: "user", content: [{ type: "input_text", text: "hi" }] }
                    ]
                })
            )
        );
        expect(out.instructions).toBe("Be brief.");
        expect(out.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "hi" }] }]);
        expect(out.store).toBe(false);
        expect(out.stream).toBe(true);
        expect(out.include).toContain("reasoning.encrypted_content");
        expect(out).not.toHaveProperty("max_output_tokens");
        expect(out).not.toHaveProperty("temperature");
    });

    it("keeps one cache key for every turn of a conversation, and another for a new one", () => {
        const turn = (history: unknown[]) =>
            JSON.parse(codexRequestBody(JSON.stringify({ model: "m", input: [{ role: "system", content: "Review." }, ...history] })))
                .prompt_cache_key as string;
        const first = { role: "user", content: [{ type: "input_text", text: "diff A" }] };
        const one = turn([first]);
        const two = turn([first, { role: "assistant", content: [{ type: "output_text", text: "reading" }] }, { role: "user", content: "go on" }]);
        const other = turn([{ role: "user", content: [{ type: "input_text", text: "diff B" }] }]);
        expect(one).toMatch(/^[0-9a-f]{32}$/);
        expect(two).toBe(one);
        expect(other).not.toBe(one);
        expect(JSON.parse(codexRequestBody(JSON.stringify({ input: [], prompt_cache_key: "conv-1" }))).prompt_cache_key).toBe("conv-1");
    });

    it("gives instructions even for a turn with no system prompt, and leaves non-JSON alone", () => {
        expect(JSON.parse(codexRequestBody('{"input":[]}')).instructions).not.toBe("");
        expect(codexRequestBody("not json")).toBe("not json");
    });
});

describe("a turn on a ChatGPT plan model", () => {
    it("answers 'hola' from Codex's backend with the plan's token and account", async () => {
        // The way Polar's chat runs a turn: streamed.
        const result = streamText({
            model: chatgptPlanLanguageModel("user-1", "gpt-plan"),
            system: "Be brief.",
            prompt: "Say hola"
        });
        expect(await result.text).toBe("hola");
        const call = state.calls[0]!;
        expect(call.url).toBe("https://chatgpt.com/backend-api/codex/responses");
        expect(call.headers.get("authorization")).toBe("Bearer plan-token");
        expect(call.headers.get("chatgpt-account-id")).toBe("acct-9");
        expect(call.body.instructions).toBe("Be brief.");
        expect(call.body.store).toBe(false);
        expect(call.body.model).toBe("gpt-plan");
        expect(call.body.prompt_cache_key).toMatch(/^[0-9a-f]{32}$/);
        expect(call.headers.get("session_id")).toBe(call.body.prompt_cache_key);
    });

    it("fails as a refused sign-in, without leaving the server, when the plan is gone", async () => {
        state.secret = null;
        await expect(askOnce(chatgptPlanLanguageModel("user-1", "gpt-plan"))).rejects.toMatchObject({ statusCode: 401 });
        expect(state.calls).toHaveLength(0);
    });

    it("renews a login that is about to end before the turn, and spends the new token", async () => {
        const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
        const fresh = jwt({ exp: Math.floor(Date.now() / 1000) + 864_000 });
        state.secret = authFile({ access_token: jwt({ exp: 1 }), refresh_token: "r-1", account_id: "acct-9" });
        state.renewal = fresh;
        await askOnce(chatgptPlanLanguageModel("user-1", "gpt-plan"));
        expect(state.calls[0]!.headers.get("authorization")).toBe(`Bearer ${fresh}`);
    });

    it("answers 401 for a login the issuer refused for good, without leaving the server", async () => {
        const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
        state.secret = authFile({ access_token: jwt({ exp: 1 }), refresh_token: "", account_id: "acct-9" });
        await expect(askOnce(chatgptPlanLanguageModel("user-1", "gpt-plan"))).rejects.toMatchObject({ statusCode: 401 });
        expect(state.calls).toHaveLength(0);
    });

    it("surfaces the backend's refusal as a failure of that status", async () => {
        state.status = 401;
        await expect(askOnce(chatgptPlanLanguageModel("user-1", "gpt-plan"))).rejects.toMatchObject({ statusCode: 401 });
    });
});
