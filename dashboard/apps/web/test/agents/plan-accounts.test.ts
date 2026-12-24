/**
 * Every stored ChatGPT sign-in is its own account: its models are listed under
 * its name, a model is spent with the credential of the account that lists it,
 * an id stored before accounts resolves to the first account that has the
 * model, and an account that cannot be read does not hide another. Only the
 * store and the network are replaced.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const authFile = (token: string, plan: string, account: string) =>
    Buffer.from(
        JSON.stringify({
            tokens: {
                access_token: token,
                refresh_token: "r",
                account_id: account,
                id_token: jwt({ "https://api.openai.com/auth": { chatgpt_plan_type: plan } })
            }
        })
    ).toString("base64");

const state = vi.hoisted(() => ({
    rows: [] as { id: string; name: string; secret: string }[],
    calls: [] as { headers: Headers }[]
}));

const asRow = (row: { id: string; name: string; secret: string }) => ({
    ...row,
    provider: "codex",
    config: "{}",
    cipher: new Uint8Array([1]),
    expired: false
});

vi.mock("@/lib/agents/model-keys", () => ({
    signinRowFor: vi.fn(async (_user: string, _env: string, id?: string) => {
        const row = id ? state.rows.find((entry) => entry.id === id) : state.rows[0];
        return row ? asRow(row) : null;
    }),
    signinRowsFor: vi.fn(async () => state.rows.map(asRow)),
    rewriteSigninSecret: vi.fn(async () => true),
    flagSigninExpired: vi.fn(async () => undefined)
}));

vi.mock("@/lib/safe-fetch", () => ({
    configuredFetch: () => async (_input: RequestInfo | URL, init?: RequestInit) => {
        state.calls.push({ headers: new Headers(init?.headers) });
        const reply = [
            { type: "response.created", response: { id: "r", created_at: 1, model: "m" } },
            { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "m1", role: "assistant", content: [] } },
            { type: "response.output_text.delta", item_id: "m1", output_index: 0, content_index: 0, delta: "hola" },
            { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "m1", role: "assistant", content: [{ type: "output_text", text: "hola" }] } },
            { type: "response.completed", response: { id: "r", usage: { input_tokens: 1, output_tokens: 1 } } }
        ]
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join("");
        return new Response(reply, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
}));

import { reviewSources } from "@/lib/agents/session-reviewer";
import { codeSourcesFor, accountModelsKey } from "@/lib/polar/agents/code-sources";
import { planAccountLabel, planTypeOf } from "@/lib/agents/chatgpt-plan-credential";
import { chatgptPlanAccountListings, planAccountForModel } from "@/lib/agents/plan-models";
import { chatgptPlanFetch, chatgptPlanProvider } from "@/lib/polar/chatgpt-plan/model";
import { isChatgptPlanProvider, planAccountOf, planProviderFor, planProviderOf } from "@/lib/polar/chatgpt-plan/accounts";

const FAR = Math.floor((Date.now() + 3_600_000 * 24) / 1000);
const token = (name: string) => jwt({ exp: FAR, name });
const GO = token("go");
const TEAM = token("team");

const models = (...slugs: string[]) => ({
    models: slugs.map((slug, index) => ({ slug, display_name: slug.toUpperCase(), visibility: "list", priority: index }))
});

/** The way ChatGPT answers: each token has its own list. */
const chatgpt = (answers: Record<string, { status: number; json: unknown }>) =>
    vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
        const bearer = init.headers.authorization!.replace("Bearer ", "");
        return answers[bearer] ?? { status: 500, json: {} };
    });

let clock = Date.now();

beforeEach(() => {
    clock += 3_600_000;
    state.calls = [];
    state.rows = [
        { id: "go-row", name: "fjrg2007OpenAI", secret: authFile(GO, "go", "acct-go") },
        { id: "team-row", name: "ChatGPT-plan", secret: authFile(TEAM, "team", "acct-team") }
    ];
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("naming an account", () => {
    it("reads the plan type from the login's own claims", () => {
        expect(planTypeOf(authFile(TEAM, "team", "a"))).toBe("team");
        expect(planTypeOf(Buffer.from(JSON.stringify({ tokens: { access_token: "x" } })).toString("base64"))).toBeNull();
    });

    it("labels it with the plan and the row's name", () => {
        expect(planAccountLabel("ChatGPT-plan", "team")).toBe("ChatGPT Team - ChatGPT-plan");
        expect(planAccountLabel("Mine", null)).toBe("ChatGPT - Mine");
    });
});

describe("two ChatGPT accounts", () => {
    it("both list their own models, grouped under their own name", async () => {
        const request = chatgpt({
            [GO]: { status: 200, json: models("gpt-6-luna", "gpt-5.6-luna") },
            [TEAM]: { status: 200, json: models("gpt-6.3-astra", "gpt-6.2-astra") }
        });
        const listings = await chatgptPlanAccountListings("u", request, clock);
        expect(listings.map((entry) => [entry.account.label, entry.models.map((model) => model.id)])).toEqual([
            ["ChatGPT Go - fjrg2007OpenAI", ["gpt-6-luna", "gpt-5.6-luna"]],
            ["ChatGPT Team - ChatGPT-plan", ["gpt-6.3-astra", "gpt-6.2-astra"]]
        ]);
        const groups = listings.map((entry) => chatgptPlanProvider(entry.account, entry.models));
        expect(groups.map((group) => group.provider)).toEqual(["chatgpt-plan.go-row", "chatgpt-plan.team-row"]);
        expect(groups[1]!.models.map((model) => model.provider)).toEqual(["chatgpt-plan.team-row", "chatgpt-plan.team-row"]);
    });

    it("one that is expired reports its own problem and does not hide the other", async () => {
        const request = chatgpt({
            [GO]: { status: 401, json: {} },
            [TEAM]: { status: 200, json: models("gpt-6.3-astra") }
        });
        const listings = await chatgptPlanAccountListings("u", request, clock);
        expect(listings[0]).toMatchObject({ problem: "expired", models: [] });
        expect(listings[0]!.account.id).toBe("go-row");
        expect(listings[1]).toMatchObject({ problem: null });
        expect(listings[1]!.models.map((model) => model.id)).toEqual(["gpt-6.3-astra"]);
    });

    it("a model is found on the account that lists it", async () => {
        const request = chatgpt({
            [GO]: { status: 200, json: models("gpt-6-luna") },
            [TEAM]: { status: 200, json: models("gpt-6.3-astra") }
        });
        expect(await planAccountForModel("u", "gpt-6.3-astra", request, clock)).toBe("team-row");
        expect(await planAccountForModel("u", "gpt-6-luna", request, clock)).toBe("go-row");
        expect(await planAccountForModel("u", "nope", request, clock)).toBeNull();
    });

    it("a turn on a model is spent with its own account's token and id", async () => {
        const body = JSON.stringify({ model: "gpt-6.3-astra", input: [] });
        await chatgptPlanFetch("u", "team-row")("https://chatgpt.com/backend-api/codex/responses", { method: "POST", body });
        expect(state.calls[0]!.headers.get("authorization")).toBe(`Bearer ${TEAM}`);
        expect(state.calls[0]!.headers.get("chatgpt-account-id")).toBe("acct-team");
        await chatgptPlanFetch("u", "go-row")("https://chatgpt.com/backend-api/codex/responses", { method: "POST", body });
        expect(state.calls[1]!.headers.get("authorization")).toBe(`Bearer ${GO}`);
        expect(state.calls[1]!.headers.get("chatgpt-account-id")).toBe("acct-go");
    });

    it("an id with no account still spends the first account", async () => {
        await chatgptPlanFetch("u")("https://chatgpt.com/backend-api/codex/responses", { method: "POST", body: "{}" });
        expect(state.calls[0]!.headers.get("authorization")).toBe(`Bearer ${GO}`);
    });

    it("an account that is gone answers 401 without leaving the server", async () => {
        const response = await chatgptPlanFetch("u", "removed-row")("https://chatgpt.com/backend-api/codex/responses", { method: "POST", body: "{}" });
        expect(response.status).toBe(401);
        expect(state.calls).toHaveLength(0);
    });
});

describe("provider ids", () => {
    const catalogue = [
        { provider: "chatgpt-plan.go-row", models: [{ model: "gpt-6-luna" }] },
        { provider: "chatgpt-plan.team-row", models: [{ model: "gpt-6.3-astra" }] }
    ];

    it("carries the account, and tells a plan from any other provider", () => {
        expect(planProviderOf("team-row")).toBe("chatgpt-plan.team-row");
        expect(planAccountOf("chatgpt-plan.team-row")).toBe("team-row");
        expect(planAccountOf("chatgpt-plan")).toBeNull();
        expect(isChatgptPlanProvider("chatgpt-plan")).toBe(true);
        expect(isChatgptPlanProvider("chatgpt-plan.team-row")).toBe(true);
        expect(isChatgptPlanProvider("openai")).toBe(false);
    });

    it("an id stored without an account resolves to the first account that lists the model", () => {
        expect(planProviderFor(catalogue, "chatgpt-plan", "gpt-6.3-astra")).toBe("chatgpt-plan.team-row");
        expect(planProviderFor(catalogue, "chatgpt-plan", "gpt-6-luna")).toBe("chatgpt-plan.go-row");
        expect(planProviderFor(catalogue, "chatgpt-plan", "unknown")).toBe("chatgpt-plan");
        expect(planProviderFor(catalogue, "openai", "gpt-6-luna")).toBe("openai");
        expect(planProviderFor(catalogue, "chatgpt-plan.go-row", "gpt-6-luna")).toBe("chatgpt-plan.go-row");
    });
});

describe("the other pickers", () => {
    it("Polar Code lists each account's own models for its source", () => {
        const option = (accountId: string, account: string) => ({
            key: `codex:${accountId}`,
            cli: "codex",
            readiness: "ready" as const,
            accountId,
            account,
            mine: true,
            machine: false,
            apiKey: false,
            env: "CODEX_CHATGPT_AUTH"
        });
        const native = new Map([
            [accountModelsKey("codex", "go-row"), [{ id: "gpt-6-luna", name: "Luna", provider: "openai" }]],
            [accountModelsKey("codex", "team-row"), [{ id: "gpt-6.3-astra", name: "Astra", provider: "openai" }]]
        ]);
        const sources = codeSourcesFor([option("go-row", "Go"), option("team-row", "Team")], [], new Map(), native);
        const ids = (key: string) => sources.find((source) => source.key === key)!.models.map((model) => model.model);
        expect(ids("account:go-row")).toContain("gpt-6-luna");
        expect(ids("account:go-row")).not.toContain("gpt-6.3-astra");
        expect(ids("account:team-row")).toContain("gpt-6.3-astra");
        expect(ids("account:team-row")).not.toContain("gpt-6-luna");
    });

    it("the reviewer shows an account that could not be read as its own row", () => {
        const rows = reviewSources(
            [{ provider: "chatgpt-plan.team-row", name: "ChatGPT Team - ChatGPT-plan", models: [{ model: "gpt-6.3-astra", name: "Astra" }] }],
            [{ source: "chatgpt-plan", reason: "expired", account: "ChatGPT Go - fjrg2007OpenAI", accountId: "go-row" }],
            () => "ChatGPT"
        );
        expect(rows.map((row) => [row.provider, row.cli, row.unavailable])).toEqual([
            ["chatgpt-plan.team-row", "codex", null],
            ["chatgpt-plan.go-row", "codex", "expired"]
        ]);
        expect(rows[1]!.name).toBe("ChatGPT Go - fjrg2007OpenAI");
    });
});
