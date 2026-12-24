/**
 * Every stored Claude subscription sign-in is its own account, named like a
 * ChatGPT one: its own picker group, an id stored without an account meaning
 * the first account, a problem of one never hiding another, and the choice of a
 * reviewer stored with the account it runs on.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    rows: [] as { id: string; name: string; config: string; expired: boolean }[],
    supported: true
}));

vi.mock("@/lib/api-session", () => ({ apiUser: async () => null }));
vi.mock("@polaris/auth", () => ({ resolveGlobalStatements: async () => [] }));
vi.mock("@polaris/db", () => ({ prisma: { agentRunner: { findMany: vi.fn(async () => []) } } }));
vi.mock("@/lib/computers/computer-commands", () => ({ sendToRunner: vi.fn(async () => true) }));
vi.mock("@/lib/computers/computer-bus", () => ({ onRunnerLive: vi.fn(), publishRunnerLive: vi.fn(async () => undefined) }));
vi.mock("@/lib/agents/model-keys", () => ({
    signinRowsFor: vi.fn(async () => state.rows)
}));
vi.mock("@/lib/polar/claude-subscription/server-runtime", () => ({ serverSdkSupported: () => state.supported }));

const accounts = await import("@/lib/polar/claude-subscription/accounts");
const ids = await import("@/lib/polar/chatgpt-plan/accounts");
const { subscriptionProvider, subscriptionModelFor } = await import("@/lib/polar/models");
const { reviewSources, reviewerAccountFor, engineForSource } = await import("@/lib/agents/session-reviewer");
const { reconnectHref, reconnectRowFor } = await import("@/lib/polar/source-problems");
const { subscriptionRouteFor } = await import("@/lib/polar/claude-subscription/route");
const { instanceModelOf } = await import("@/lib/agents/repo-model-service");

beforeEach(() => {
    state.supported = true;
    state.rows = [
        { id: "work-row", name: "Work", config: "{}", expired: false },
        { id: "home-row", name: "Home", config: JSON.stringify({ subscriptionType: "max" }), expired: true }
    ];
});

describe("naming an account", () => {
    it("labels it with the plan when the row says one, else with the name alone", () => {
        expect(accounts.claudeAccountLabel("Home", "max")).toBe("Claude Max - Home");
        expect(accounts.claudeAccountLabel("Work", null)).toBe("Claude - Work");
        expect(accounts.claudePlanTypeOf(JSON.stringify({ subscriptionType: " Pro " }))).toBe("pro");
        expect(accounts.claudePlanTypeOf("not json")).toBeNull();
        expect(accounts.claudePlanTypeOf("{}")).toBeNull();
    });

    it("lists every stored sign-in as its own account, best first", async () => {
        const list = await accounts.claudeAccounts("u");
        expect(list.map((one) => [one.id, one.label, one.expired])).toEqual([
            ["work-row", "Claude - Work", false],
            ["home-row", "Claude Max - Home", true]
        ]);
    });

    it("lists none where this server cannot run Claude Code (a computer answers as before)", async () => {
        state.supported = false;
        expect(await accounts.claudeAccountsServed("u")).toEqual([]);
    });

    it("reports an expired account's own problem, on its own row, and not the other", async () => {
        const problems = accounts.claudeProblemsOf(await accounts.claudeAccounts("u"));
        expect(problems).toEqual([
            { source: "claude-subscription", reason: "expired", account: "Claude Max - Home", accountId: "home-row" }
        ]);
    });
});

describe("provider ids", () => {
    const catalogue = [
        subscriptionProvider("Claude", undefined, { id: "work-row", label: "Claude - Work" }),
        subscriptionProvider("Claude", undefined, { id: "other-row", label: "Claude - Other" })
    ];

    it("an account is its own group, named for it, with its own provider on every model", () => {
        expect(catalogue.map((group) => [group.provider, group.name])).toEqual([
            ["claude-subscription.work-row", "Claude - Work"],
            ["claude-subscription.other-row", "Claude - Other"]
        ]);
        expect(new Set(catalogue[1]!.models.map((model) => model.provider))).toEqual(new Set(["claude-subscription.other-row"]));
        expect(subscriptionProvider().provider).toBe("claude-subscription");
    });

    it("carries the account and tells a Claude plan from any other provider", () => {
        expect(ids.claudeProviderOf("work-row")).toBe("claude-subscription.work-row");
        expect(ids.claudeAccountOf("claude-subscription.work-row")).toBe("work-row");
        expect(ids.claudeAccountOf("claude-subscription")).toBeNull();
        expect(ids.isClaudePlanProvider("claude-subscription")).toBe(true);
        expect(ids.isClaudePlanProvider("claude-subscription.work-row")).toBe(true);
        expect(ids.isClaudePlanProvider("anthropic")).toBe(false);
        expect(ids.isClaudePlanProvider("chatgpt-plan.x")).toBe(false);
        expect(ids.accountOfPlanProvider("chatgpt-plan.go")).toBe("go");
    });

    it("an id stored without an account resolves to the first account that lists the model", () => {
        expect(ids.planProviderFor(catalogue, "claude-subscription", "sonnet")).toBe("claude-subscription.work-row");
        expect(ids.planProviderFor(catalogue, "claude-subscription", "unknown")).toBe("claude-subscription");
        expect(ids.planProviderFor(catalogue, "claude-subscription.other-row", "sonnet")).toBe("claude-subscription.other-row");
        // a ChatGPT id is never read as a Claude one
        expect(ids.planProviderFor(catalogue, "chatgpt-plan", "sonnet")).toBe("chatgpt-plan");
    });

    it("an Anthropic model's subscription stand-in is the first Claude account", () => {
        expect(subscriptionModelFor("claude-sonnet-4-5", catalogue)?.provider).toBe("claude-subscription.work-row");
    });
});

describe("where an account's turn runs", () => {
    const deps = (supported: boolean, runner: string | null, first = "work-row") => ({
        runnerFor: async () => runner,
        linked: async () => true,
        serverSupported: () => supported,
        defaultAccount: async () => first
    });

    it("a bare legacy id runs on the computer while one is online, as before", async () => {
        expect(await subscriptionRouteFor("u", deps(true, "runner-1"))).toEqual({ kind: "computer", runnerId: "runner-1" });
    });

    it("the default (first, or only) account runs on the computer while one is online", async () => {
        expect(await subscriptionRouteFor("u", deps(true, "runner-1"), "work-row")).toEqual({ kind: "computer", runnerId: "runner-1" });
    });

    it("a different, explicitly chosen account runs on the server with its own token", async () => {
        expect(await subscriptionRouteFor("u", deps(true, "runner-1"), "home-row")).toEqual({ kind: "server" });
    });

    it("with no computer online every account runs on the server", async () => {
        expect(await subscriptionRouteFor("u", deps(true, null), "work-row")).toEqual({ kind: "server" });
        expect(await subscriptionRouteFor("u", deps(true, null), "home-row")).toEqual({ kind: "server" });
    });

    it("another account falls back to the computer only where the server cannot run Claude Code", async () => {
        expect(await subscriptionRouteFor("u", deps(false, "runner-1"), "home-row")).toEqual({ kind: "computer", runnerId: "runner-1" });
        expect(await subscriptionRouteFor("u", deps(false, null), "home-row")).toEqual({ kind: "none" });
    });
});

describe("the reviewer and repository runs keep the account", () => {
    const chat = (...accountsOf: string[]) =>
        accountsOf.map((id) => ({ provider: ids.claudeProviderOf(id), name: id, models: [{ model: "sonnet", name: "Sonnet" }] }));

    it("a Claude account reviews on Claude Code and is its own row", () => {
        expect(engineForSource("claude-subscription.work-row").cli).toBe("claude");
        const rows = reviewSources(chat("work-row", "other-row"), [], () => "Claude");
        expect(rows.map((row) => [row.provider, row.account])).toEqual([
            ["claude-subscription.work-row", "work-row"],
            ["claude-subscription.other-row", "other-row"]
        ]);
        const withProblem = reviewSources(
            chat("work-row"),
            [{ source: "claude-subscription", reason: "expired", account: "Claude Max - Home", accountId: "home-row" }],
            () => "Claude"
        );
        expect(withProblem[1]).toMatchObject({ provider: "claude-subscription.home-row", account: "home-row", unavailable: "expired", cli: "claude" });
    });

    it("two accounts listing the same model keep the one chosen, not the first", () => {
        const rows = reviewSources(chat("work-row", "other-row"), [], () => "Claude");
        expect(reviewerAccountFor(rows, "claude", "sonnet", "other-row")).toBe("other-row");
        expect(reviewerAccountFor(rows, "claude", "sonnet", "work-row")).toBe("work-row");
    });

    it("drops an account that no longer lists the model, names another tool, or is absent", () => {
        const rows = reviewSources(chat("work-row"), [], () => "Claude");
        expect(reviewerAccountFor(rows, "claude", "opus", "work-row")).toBeNull();
        expect(reviewerAccountFor(rows, "codex", "sonnet", "work-row")).toBeNull();
        expect(reviewerAccountFor(rows, "claude", "sonnet", "removed-row")).toBeNull();
        expect(reviewerAccountFor(rows, "claude", "sonnet", null)).toBeNull();
        expect(reviewerAccountFor(rows, null, "sonnet", "work-row")).toBeNull();
    });

    it("a repository run on a Claude account is served by that account's group", () => {
        const source = { kind: "subscription", polarProvider: null, logo: "anthropic", accountId: "other-row" } as const;
        const served = instanceModelOf(source, { provider: "", model: "claude-sonnet-4-5" }, chat("work-row", "other-row"));
        expect(served).toEqual({ provider: "claude-subscription.other-row", model: "sonnet" });
        // a source with no account of its own is served by the first
        const bare = instanceModelOf({ ...source, accountId: null }, { provider: "", model: "sonnet" }, chat("work-row", "other-row"));
        expect(bare).toEqual({ provider: "claude-subscription.work-row", model: "sonnet" });
    });
});

describe("Reconnect names the account", () => {
    it("opens the providers screen on that account's sign-in", () => {
        expect(reconnectHref({ source: "claude-subscription", accountId: "home-row" })).toBe(
            "/polar/settings/providers?reconnect=CLAUDE_CODE_OAUTH_TOKEN&account=home-row"
        );
        expect(reconnectHref({ source: "chatgpt-plan", accountId: "go row" })).toBe(
            "/polar/settings/providers?reconnect=CODEX_CHATGPT_AUTH&account=go%20row"
        );
        expect(reconnectHref({ source: "chatgpt-plan" })).toBe("/polar/settings/providers?reconnect=CODEX_CHATGPT_AUTH");
        expect(reconnectHref({ source: "provider-keys" })).toBe("/polar/settings/providers");
    });

    it("picks that account's row, else the first row of the sign-in", () => {
        const rows = [
            { id: "a", provider: "codex" },
            { id: "b", provider: "codex" },
            { id: "c", provider: "claude" }
        ];
        expect(reconnectRowFor(rows, "codex", "b")?.id).toBe("b");
        expect(reconnectRowFor(rows, "codex", "gone")?.id).toBe("a");
        expect(reconnectRowFor(rows, "codex", null)?.id).toBe("a");
        // an id of another sign-in's row is not this one's
        expect(reconnectRowFor(rows, "codex", "c")?.id).toBe("a");
        expect(reconnectRowFor(rows, undefined, "a")).toBeUndefined();
    });
});
