/**
 * The reviewer agent: a head is reviewed once, a failed automatic pass is
 * retried up to a bound, the container gets nothing that can push and no line
 * break in its environment, the result is read back bounded and only from a
 * block that parses, and requested changes reach the session once, under its
 * feedback switch. The container engine is mocked throughout.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

import * as core from "@polaris/core";
import * as reviewer from "@/lib/agents/session-reviewer";
import { requestReview, sweepReviews, type ReviewerDeps } from "@/lib/agents/session-reviewer-service";

const SHA = "a".repeat(40);
const claude = reviewer.reviewerCli("claude")!;

const open = { state: "open", draft: false, headSha: SHA };
const run = (over: Partial<reviewer.PlanRun> = {}): reviewer.PlanRun => ({
    headSha: SHA,
    attempt: 1,
    state: "complete",
    verdict: null,
    trigger: "auto",
    ...over
});

describe("planReview", () => {
    it("starts the first pass on a new head", () => {
        expect(reviewer.planReview(open, [], "auto")).toEqual({ start: true, attempt: 1 });
        expect(reviewer.planReview(open, [run({ headSha: "b".repeat(40), verdict: "approved" })], "auto")).toEqual({
            start: true,
            attempt: 1
        });
    });

    it("does not review the same head again", () => {
        expect(reviewer.planReview(open, [run({ verdict: "approved" })], "auto")).toEqual({
            start: false,
            reason: "already_approved"
        });
        expect(reviewer.planReview(open, [run({ verdict: "changes_requested" })], "auto")).toMatchObject({
            reason: "changes_requested_same_sha"
        });
        expect(reviewer.planReview(open, [run({ state: "running" })], "auto")).toMatchObject({ reason: "review_running" });
        expect(reviewer.planReview(open, [run({ state: "cancelled" })], "auto")).toMatchObject({
            reason: "cancelled_same_sha"
        });
    });

    it("retries a failed automatic pass up to the bound", () => {
        const failed = (attempt: number) => run({ state: "failed", attempt });
        expect(reviewer.planReview(open, [failed(1), failed(2)], "auto")).toEqual({ start: true, attempt: 3 });
        expect(reviewer.planReview(open, [failed(1), failed(2), failed(3)], "auto")).toMatchObject({
            reason: "failed_same_sha_retry_limit"
        });
    });

    it("skips drafts, closed and merged pull requests", () => {
        expect(reviewer.planReview({ ...open, draft: true }, [], "auto")).toMatchObject({ reason: "draft_pr" });
        expect(reviewer.planReview({ ...open, state: "closed" }, [], "auto")).toMatchObject({ reason: "closed_pr" });
        expect(reviewer.planReview({ ...open, state: "merged" }, [], "auto")).toMatchObject({ reason: "merged_pr" });
        expect(reviewer.planReview({ ...open, headSha: "" }, [], "auto")).toMatchObject({ reason: "missing_head_sha" });
    });

    it("lets a person ask again unless one is running", () => {
        expect(reviewer.planReview(open, [run({ verdict: "approved" })], "manual")).toEqual({ start: true, attempt: 2 });
        expect(reviewer.planReview(open, [run({ state: "running" })], "manual")).toMatchObject({ start: false });
    });
});

describe("parseReviewOutput", () => {
    const block = (body: unknown) => `${reviewer.BEGIN}\n${JSON.stringify(body)}\n${reviewer.END}`;

    it("reads the last block that parses, skipping an echoed template", () => {
        const output = [
            reviewer.reviewerPrompt({ repoFullName: "o/r", number: 1, headSha: SHA, baseBranch: "main" }),
            "thinking...",
            block({ verdict: "changes_requested", summary: "One bug.", findings: [{ path: "a.ts", line: 3, body: "Null check." }] })
        ].join("\n");
        expect(reviewer.parseReviewOutput(output)).toEqual({
            verdict: "changes_requested",
            summary: "One bug.",
            findings: [{ path: "a.ts", line: 3, body: "Null check." }]
        });
    });

    it("is null without a block, and drops malformed findings", () => {
        expect(reviewer.parseReviewOutput("no result here")).toBeNull();
        expect(reviewer.parseReviewOutput(block({ verdict: "maybe" }))).toBeNull();
        const parsed = reviewer.parseReviewOutput(
            block({ verdict: "changes_requested", findings: [{ path: "", body: "x" }, { nope: 1 }] })
        );
        // Changes asked with nothing to act on read as approved.
        expect(parsed).toEqual({ verdict: "approved", summary: "", findings: [] });
    });

    it("bounds the summary and the findings", () => {
        const findings = Array.from({ length: reviewer.FINDINGS_MAX + 10 }, (_, i) => ({
            path: `f${i}.ts`,
            line: i + 1,
            body: "y".repeat(reviewer.FINDING_MAX + 5)
        }));
        const parsed = reviewer.parseReviewOutput(
            block({ verdict: "changes_requested", summary: "s".repeat(reviewer.SUMMARY_MAX + 100), findings })
        )!;
        expect(parsed.summary).toHaveLength(reviewer.SUMMARY_MAX);
        expect(parsed.findings).toHaveLength(reviewer.FINDINGS_MAX);
        expect(parsed.findings[0]!.body).toHaveLength(reviewer.FINDING_MAX);
    });
});

describe("the container", () => {
    const input = {
        repoFullName: "acme/app",
        number: 4,
        headSha: SHA,
        baseBranch: "main",
        cli: claude,
        model: "claude-opus-4",
        auth: "Authorization: Basic eA==",
        credentials: { ANTHROPIC_API_KEY: "k" }
    };

    it("carries no push credential and no line break", () => {
        const env = reviewer.reviewerEnv(input, { user: "node", home: "/home/node" });
        for (const value of Object.values(env)) expect(core.hasControlCharacter(value)).toBe(false);
        expect(env).not.toHaveProperty("GH_TOKEN");
        expect(env).not.toHaveProperty("GITHUB_TOKEN");
        expect(Object.keys(env).some((key) => key.startsWith("POLARIS_SESSION"))).toBe(false);
        const run = Buffer.from(env.POLARIS_REVIEW_RUN!, "base64").toString("utf8");
        expect(run).toContain("'-p'");
        // The model goes where the catalog says the tool reads it.
        if (claude.model?.flag) expect(run).toContain("claude-opus-4");
        else if (claude.model?.env) expect(env[claude.model.env]).toBe("claude-opus-4");
    });

    it("drops the clone credential before the tool and turns hooks off", () => {
        const script = reviewer.reviewerScript(": setup");
        const unset = script.indexOf("unset POLARIS_REVIEW_AUTH");
        expect(unset).toBeGreaterThan(script.indexOf("fetch"));
        expect(unset).toBeLessThan(script.indexOf("as_agent"));
        expect(script).toContain("core.hooksPath /dev/null");
        expect(script).not.toContain("credential.helper");
    });

    it("refuses values that could reach a shell or a ref", () => {
        const home = { user: "node", home: "/home/node" };
        expect(() => reviewer.reviewerEnv({ ...input, headSha: "HEAD" }, home)).toThrow();
        expect(() => reviewer.reviewerEnv({ ...input, baseBranch: "main;rm -rf /" }, home)).toThrow();
        expect(() => reviewer.reviewerEnv({ ...input, repoFullName: "../x" }, home)).toThrow();
        expect(() => reviewer.reviewerEnv({ ...input, credentials: { K: "a\nb" } }, home)).toThrow(/K/);
        const unsafe = reviewer.reviewerCommand(claude, "x; rm -rf /");
        expect(unsafe.line).not.toContain("rm -rf");
    });

    it("only offers tools with a headless or review mode", () => {
        expect(reviewer.reviewerClis().length).toBeGreaterThan(0);
        for (const cli of reviewer.reviewerClis()) expect(reviewer.reviewFlags(cli)?.length).toBeGreaterThan(0);
    });

    it("offers Codex, read-only, with the prompt on stdin", () => {
        const codex = reviewer.reviewerCli("codex");
        expect(codex).not.toBeNull();
        const command = reviewer.reviewerCommand(codex!, null).line;
        expect(command).toContain("'exec' '--sandbox' 'read-only'");
        expect(command).toContain("'-'");
        expect(command).not.toContain("dangerously");
    });
});

function deps(over: Partial<ReviewerDeps> = {}): ReviewerDeps & { calls: Record<string, unknown[][]> } {
    const calls: Record<string, unknown[][]> = {};
    const track =
        <A extends unknown[], R>(name: string, value: (...args: A) => R) =>
        (...args: A) => {
            (calls[name] ??= []).push(args);
            return value(...args);
        };
    const base: ReviewerDeps = {
        now: () => 1_000_000_000,
        session: track("session", async () => ({
            state: "running",
            ownerId: "u1",
            hostId: null,
            sharedHome: false,
            autoFeedback: true,
            repoFullName: "acme/app",
            reviewer: { cli: "claude", model: null }
        })),
        pull: track("pull", async () => ({ state: "open", draft: false, headSha: SHA, targetBranch: "main" })),
        runs: track("runs", async () => []),
        create: track("create", async () => "rev-1"),
        cloneAuth: track("cloneAuth", async () => "Authorization: Basic eA=="),
        credentials: track("credentials", async () => ({})),
        nativeEnv: track("nativeEnv", async () => ({})),
        start: track("start", async () => undefined),
        containerState: track("containerState", async () => "stopped" as const),
        logs: track("logs", async () => ""),
        remove: track("remove", async () => undefined),
        finish: track("finish", async () => true),
        running: track("running", async () => []),
        words: track("words", async () => (key: string, values?: Record<string, string | number>) =>
            `${key}${values ? JSON.stringify(values) : ""}`),
        enqueue: track("enqueue", async () => true),
        markFedBack: track("markFedBack", async () => undefined),
        deliver: track("deliver", async () => undefined)
    };
    return Object.assign({ ...base, ...over }, { calls });
}

describe("requestReview", () => {
    it("opens a row and starts its container on the session's machine", async () => {
        const d = deps();
        expect(await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, d)).toEqual({
            started: true,
            reviewId: "rev-1"
        });
        expect(d.calls.create![0]![0]).toMatchObject({ headSha: SHA, attempt: 1, cli: "claude", trigger: "auto" });
        const [target, name, env] = d.calls.start![0]! as [unknown, string, Record<string, string>];
        expect(target).toEqual({ hostId: null, ownerId: "u1", sharedHome: false });
        expect(name).toBe(reviewer.reviewContainerName("rev-1"));
        expect(env.POLARIS_REVIEW_SHA).toBe(SHA);
    });

    it("hands the stored account to the credential read, and none for a choice stored before accounts", async () => {
        const stored = deps({
            session: async () => ({
                state: "running",
                ownerId: "u1",
                hostId: null,
                sharedHome: false,
                autoFeedback: true,
                repoFullName: "acme/app",
                reviewer: { cli: "codex", model: "gpt-6", account: "team-row" }
            })
        });
        await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, stored);
        expect(stored.calls.credentials![0]!.slice(1).map((one) => (typeof one === "object" ? null : one))).toEqual([null, "gpt-6", "team-row"]);
        const old = deps();
        await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, old);
        expect(old.calls.credentials![0]![3]).toBeNull();
    });

    it("starts nothing without a reviewer, for an ended session, or twice for one head", async () => {
        const none = deps({
            session: async () => ({
                state: "running",
                ownerId: "u1",
                hostId: null,
                sharedHome: false,
                autoFeedback: true,
                repoFullName: "acme/app",
                reviewer: null
            })
        });
        expect(await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, none)).toEqual({
            started: false,
            reason: "missing_reviewer"
        });
        const raced = deps({ create: async () => null });
        expect(await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, raced)).toMatchObject({
            reason: "review_running"
        });
        expect(raced.calls.start).toBeUndefined();
        const approved = deps({ runs: async () => [run({ verdict: "approved" })] });
        expect(await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, approved)).toMatchObject({
            reason: "already_approved"
        });
    });

    it("records a start that failed instead of throwing", async () => {
        const d = deps({
            start: async () => {
                throw new Error("daemon refused");
            }
        });
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, d)).toEqual({
            started: false,
            reason: "start_failed"
        });
        errors.mockRestore();
        expect(d.calls.finish![0]).toEqual(["rev-1", { state: "failed", error: "start_failed" }]);
    });
});

describe("sweepReviews", () => {
    const row = { id: "rev-1", sessionId: "s1", number: 4, hostId: null, startedAt: new Date(1_000_000_000 - 60_000) };
    const output = `${reviewer.BEGIN}\n${JSON.stringify({
        verdict: "changes_requested",
        summary: "Fix it.",
        findings: [{ path: "a.ts", line: 2, body: "Handle null." }]
    })}\n${reviewer.END}`;

    it("stores the result, removes the container and queues the changes once", async () => {
        const d = deps({ running: async () => [row], logs: async () => output });
        const base = d.session;
        d.session = async (id) => ({ ...(await base(id))!, state: "idle" });
        expect(await sweepReviews(d)).toBe(1);
        expect(d.calls.finish![0]![1]).toMatchObject({ state: "complete", verdict: "changes_requested" });
        expect(d.calls.remove).toHaveLength(1);
        const [, owner, key, text] = d.calls.enqueue![0]! as string[];
        expect(owner).toBe("u1");
        expect(key).toBe("reviewer:4");
        expect(text).toContain("a.ts:2");
        expect(d.calls.markFedBack).toEqual([["rev-1"]]);
        expect(d.calls.deliver).toEqual([["s1"]]);
    });

    it("does not queue twice when another sweep closed the row first", async () => {
        const d = deps({ running: async () => [row], logs: async () => output, finish: async () => false });
        expect(await sweepReviews(d)).toBe(0);
        expect(d.calls.enqueue).toBeUndefined();
    });

    it("respects the session's feedback switch", async () => {
        const d = deps({
            running: async () => [row],
            logs: async () => output,
            session: async () => ({
                state: "running",
                ownerId: "u1",
                hostId: null,
                sharedHome: false,
                autoFeedback: false,
                repoFullName: "acme/app",
                reviewer: { cli: "claude", model: null }
            })
        });
        await sweepReviews(d);
        expect(d.calls.enqueue).toBeUndefined();
    });

    it("leaves a running pass alone, and fails one past its timeout", async () => {
        const live = deps({ running: async () => [row], containerState: async () => "running" });
        expect(await sweepReviews(live)).toBe(0);
        expect(live.calls.finish).toBeUndefined();
        const old = { ...row, startedAt: new Date(1_000_000_000 - reviewer.REVIEW_TIMEOUT_MS - 1) };
        const stuck = deps({ running: async () => [old], containerState: async () => "running" });
        await sweepReviews(stuck);
        expect(stuck.calls.remove).toHaveLength(1);
        expect(stuck.calls.finish![0]![1]).toMatchObject({ state: "failed", error: "timed_out" });
    });

    it("gives a container that has not appeared a grace period", async () => {
        const fresh = deps({ running: async () => [row], containerState: async () => "gone" });
        await sweepReviews(fresh);
        expect(fresh.calls.finish).toBeUndefined();
        const old = { ...row, startedAt: new Date(1_000_000_000 - reviewer.START_GRACE_MS - 1) };
        const lost = deps({ running: async () => [old], containerState: async () => "gone" });
        await sweepReviews(lost);
        expect(lost.calls.finish![0]![1]).toMatchObject({ state: "failed", error: "container_gone" });
    });

    it("fails a pass that printed no result, without feedback", async () => {
        const d = deps({ running: async () => [row], logs: async () => "crashed" });
        await sweepReviews(d);
        expect(d.calls.finish![0]![1]).toMatchObject({ state: "failed", error: "no_result" });
        expect(d.calls.enqueue).toBeUndefined();
    });
});

describe("a review on a ChatGPT plan", () => {
    const PLAN = Buffer.from(JSON.stringify({ tokens: { access_token: "t", account_id: "a" } })).toString("base64");

    it("is started by a pull request event on Codex, signed in with the plan's file", async () => {
        const d = deps({
            session: async () => ({
                state: "running",
                ownerId: "u1",
                hostId: null,
                sharedHome: false,
                autoFeedback: true,
                repoFullName: "acme/app",
                reviewer: { cli: "codex", model: null }
            }),
            // What a session's own selection yields for an account holding a ChatGPT plan.
            credentials: async (_owner, cli) => ({ CODEX_CHATGPT_AUTH: cli.id === "codex" ? PLAN : "" })
        });
        const outcome = await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, d);
        expect(outcome).toEqual({ started: true, reviewId: "rev-1" });
        const [, name, env] = d.calls.start![0] as [unknown, string, Record<string, string>];
        expect(name).toMatch(/^polaris-review-/);
        expect(env.CODEX_CHATGPT_AUTH).toBe(PLAN);
        expect(env.POLARIS_CREDENTIAL_FILES).toBe("CODEX_CHATGPT_AUTH=.codex/auth.json");
        const run = Buffer.from(env.POLARIS_REVIEW_RUN!, "base64").toString("utf8");
        expect(run).toContain("'codex'");
        expect(run).toContain("'exec'");
        expect(d.calls.create![0]![0]).toMatchObject({ cli: "codex" });
    });

    it("puts the plan's file where Codex reads it before the review, and keeps it out of the tool's environment", () => {
        const script = reviewer.reviewerScript(": setup");
        expect(script).toContain("POLARIS_CREDENTIAL_FILES");
        expect(script.indexOf("base64 -d")).toBeLessThan(script.indexOf("as_agent"));
        expect(script).toContain('unset "$name"');
    });
});

describe("a review on every kind of source", () => {
    const sessionOn = (cli: string, model: string | null) =>
        deps({
            session: async () => ({
                state: "running",
                ownerId: "u1",
                hostId: null,
                sharedHome: false,
                autoFeedback: true,
                repoFullName: "acme/app",
                reviewer: { cli, model }
            }),
            nativeEnv: async (id, picked) =>
                reviewer.nativeReviewEnv({ baseUrl: "https://polaris.test/", token: `rv.${id}.sig`, model: picked, bundleRoute: "/api/agents/native/bundle" })
        });
    const started = async (cli: string, model: string | null) => {
        const d = sessionOn(cli, model);
        expect(await requestReview({ sessionId: "s1", number: 4, trigger: "auto" }, d)).toEqual({ started: true, reviewId: "rev-1" });
        return (d.calls.start![0] as [unknown, string, Record<string, string>])[2];
    };

    it("sends each source to the engine that can serve it", () => {
        expect(reviewer.engineForSource("claude-subscription").cli).toBe("claude");
        expect(reviewer.engineForSource("anthropic").cli).toBe("claude");
        expect(reviewer.engineForSource("chatgpt-plan").cli).toBe("codex");
        expect(reviewer.engineForSource("openai").cli).toBe("codex");
        for (const other of ["groq", "openrouter", "local-models", "server-models"])
            expect(reviewer.engineForSource(other).cli).toBe(core.NATIVE_AGENT_CLI);
        expect(reviewer.engineForSource("groq").model("llama-3")).toBe("groq/llama-3");
        expect(reviewer.engineForSource("groq").model("groq/llama-3")).toBe("groq/llama-3");
    });

    it("lists every connected source, and says why one cannot review", () => {
        const rows = reviewer.reviewSources(
            [
                { provider: "groq", name: "Groq", models: [{ model: "llama-3", name: "Llama 3" }] },
                { provider: "claude-subscription", name: "Claude", models: [{ model: "sonnet", name: "Sonnet" }] },
                { provider: "empty", name: "Empty", models: [] }
            ],
            [{ source: "chatgpt-plan", reason: "expired" }],
            (source) => source
        );
        const by = Object.fromEntries(rows.map((row) => [row.provider, row]));
        expect(by.groq).toMatchObject({ cli: "polaris-native", unavailable: null, models: [{ id: "groq/llama-3" }] });
        expect(by["claude-subscription"]).toMatchObject({ cli: "claude", unavailable: null });
        expect(by.empty!.unavailable).toBe("noModels");
        expect(by["chatgpt-plan"]).toMatchObject({ cli: "codex", unavailable: "expired", models: [] });
    });

    it("reviews an API-key provider on the native engine, through this Polaris and not a provider key", async () => {
        const env = await started("polaris-native", "groq/llama-3");
        expect(env.POLARIS_MODEL).toBe("groq/llama-3");
        expect(env.POLARIS_URL).toBe("https://polaris.test");
        expect(env.POLARIS_SESSION_TOKEN).toMatch(/^rv\.rev-1\./);
        expect(env.POLARIS_NATIVE_BUNDLE).toBe("https://polaris.test/api/agents/native/bundle");
        expect(Object.keys(env).some((key) => /API_KEY|GH_TOKEN/.test(key))).toBe(false);
        const run = Buffer.from(env.POLARIS_REVIEW_RUN!, "base64").toString("utf8");
        expect(run).toContain("'polaris-agent'");
        expect(run).toContain("'-p'");
        expect(run).toContain('PATH="$POLARIS_STATE_DIR/bin:$PATH"');
    });

    it("reviews a Claude plan on Claude Code", async () => {
        const env = await started("claude", "sonnet");
        expect(Buffer.from(env.POLARIS_REVIEW_RUN!, "base64").toString("utf8")).toContain("'claude'");
        expect(env).not.toHaveProperty("POLARIS_SESSION_TOKEN");
    });

    it("reviews a ChatGPT plan on Codex", async () => {
        const env = await started("codex", null);
        expect(Buffer.from(env.POLARIS_REVIEW_RUN!, "base64").toString("utf8")).toContain("'codex'");
        expect(env).not.toHaveProperty("POLARIS_SESSION_TOKEN");
    });
});
