/**
 * An agent whose engine is a coding tool delivers its work: the session is left
 * to finish on its own, and the run ends with what became of the pull request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    admit: vi.fn(),
    start: vi.fn(),
    repo: vi.fn(),
    linked: vi.fn(),
    running: vi.fn(),
    session: vi.fn(),
    user: vi.fn(),
    use: true,
    agents: true,
    org: null as { permissions: string[] } | null
}));
vi.mock("@/lib/mcp/acting-user", () => ({ actingUser: mocks.user }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: mocks.use }) }));
vi.mock("@/lib/session", () => ({
    sessionCan: async (_user: unknown, permission: string) =>
        permission === "agents.manage" && mocks.agents
}));
vi.mock("@/lib/workspace-host", () => ({ orgAccess: async () => mocks.org }));
vi.mock("@/lib/agents/shelf", () => ({ ORG_AGENTS_PERMISSION: "org.agents.manage" }));
vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: { findFirst: mocks.repo },
        agentSession: { findUnique: mocks.session },
        agentSessionEvent: { findMany: async () => [{ kind: "turn.end" }] }
    }
}));
vi.mock("@/lib/polar/always-on/db", () => ({
    alwaysOnDb: () => ({ polarAgentRun: { updateMany: mocks.linked, findMany: mocks.running } })
}));
vi.mock("@/lib/polar/always-on/memory", () => ({ notesPrompt: async () => "" }));
vi.mock("@/lib/polar/always-on/run-chat", () => ({ runPrompt: () => "Fix the flaky test" }));
vi.mock("@/lib/polar/always-on/engine", () => ({ settleRun: vi.fn() }));
vi.mock("@/lib/agents/session-schedule-notices", () => ({
    turnOutcome: (_state: string, events: { kind: string }[]) =>
        events.some((event) => event.kind === "turn.end") ? "done" : null
}));
vi.mock("@/lib/agents/session-queue", () => ({ admitSession: mocks.admit }));
vi.mock("@/lib/agents/session-runtime", () => ({ deliverFirstPrompt: async () => undefined }));
vi.mock("@/lib/agents/session-service", () => ({
    SessionRefusal: class extends Error {},
    readableFailure: () => ""
}));
vi.mock("@/lib/agents/session-finish", () => ({ startFinish: mocks.start }));

import { newFinish, type PolarFinish } from "@/lib/polar/finish";
import type { AgentRecord, RunRecord } from "@/lib/polar/always-on/db";
import { settleRun } from "@/lib/polar/always-on/engine";
import { codeRunOutcome, followCodeRuns, startCodeRun } from "@/lib/polar/always-on/run-code";

const agent = (over: Partial<AgentRecord> = {}) =>
    ({
        id: "agent",
        ownerId: "owner",
        name: "Night shift",
        engine: "claude",
        instructions: "Keep the suite green.",
        delivery: "merge",
        codeRepoId: "repo",
        codeMode: "auto",
        permission: null,
        account: null,
        orgId: null,
        ...over
    }) as unknown as AgentRecord;
const run = (userId = "owner") => ({ id: "run", userId }) as unknown as RunRecord;

beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.mockImplementation(async (id: string) => ({ id }));
    mocks.use = true;
    mocks.agents = true;
    mocks.org = null;
    mocks.repo.mockResolvedValue({ id: "repo" });
    mocks.admit.mockResolvedValue({ session: { id: "session" }, queuedAt: null, startError: null });
});

describe("a code run", () => {
    it.each([
        ["merge", "merge"],
        ["pr", "pull"]
    ])("set to %s leaves its session to finish with %s", async (delivery, mode) => {
        expect(await startCodeRun(agent({ delivery }), run())).toBe("later");
        expect(mocks.start).toHaveBeenCalledWith(
            "session",
            mode,
            expect.stringContaining("Fix the flaky test")
        );
    });

    it("never ships for somebody else, who gets no repository", async () => {
        await startCodeRun(agent(), run("guest"));
        expect(mocks.admit.mock.calls[0]![0].repoId).toBeNull();
        expect(mocks.start).not.toHaveBeenCalled();
    });
});

describe("a code run of somebody whose access ended", () => {
    it.each([
        ["Polar was taken away", "no_access", () => (mocks.use = false)],
        ["the account is gone", "no_access", () => mocks.user.mockResolvedValue(null)],
        ["agent work was taken away", "no_code", () => (mocks.agents = false)]
    ])("starts nothing once %s", async (_, error, change) => {
        change();
        expect(await startCodeRun(agent(), run())).toEqual({ ok: false, error });
        expect(mocks.admit).not.toHaveBeenCalled();
    });

    it("starts nothing in an organization that no longer lets them", async () => {
        expect(await startCodeRun(agent({ orgId: "org" }), run())).toEqual({
            ok: false,
            error: "no_code"
        });
        mocks.org = { permissions: [] };
        expect(await startCodeRun(agent({ orgId: "org" }), run())).toEqual({
            ok: false,
            error: "no_code"
        });
        expect(mocks.admit).not.toHaveBeenCalled();
        mocks.org = { permissions: ["org.agents.manage"] };
        expect(await startCodeRun(agent({ orgId: "org" }), run())).toBe("later");
    });
});

describe("where a code run stands", () => {
    const finish = (over: Partial<PolarFinish>) => ({ ...newFinish("merge", 0), ...over });
    const turn = [{ kind: "turn.end" }];

    it("goes on past a turn until the work is merged", () => {
        expect(codeRunOutcome("idle", finish({}), turn)).toBeNull();
        expect(codeRunOutcome("idle", finish({ status: "opened" }), turn)).toBeNull();
        expect(codeRunOutcome("idle", finish({ status: "merged" }), turn)).toEqual({ ok: true });
    });

    it("ends with the pull request when that was all", () => {
        expect(codeRunOutcome("idle", finish({ mode: "pull", status: "opened" }), turn)).toEqual({
            ok: true
        });
    });

    it("tells work that stopped short from work with nothing to change", () => {
        expect(
            codeRunOutcome("idle", finish({ status: "stopped", reason: "protected" }), turn)
        ).toEqual({
            ok: false,
            error: "unfinished"
        });
        expect(
            codeRunOutcome("idle", finish({ status: "stopped", reason: "noChanges" }), turn)
        ).toEqual({ ok: true });
    });

    it("fails when the session dies before it finished", () => {
        expect(codeRunOutcome("failed", finish({}), [])).toEqual({ ok: false, error: "session" });
    });

    it("follows the turn where there is nothing to deliver", () => {
        expect(codeRunOutcome("idle", null, [])).toBeNull();
        expect(codeRunOutcome("idle", null, turn)).toEqual({ ok: true });
    });
});

describe("what a code run cost", () => {
    it("is kept on the run, so the agent's daily limit counts it", async () => {
        const started = new Date();
        mocks.running.mockResolvedValue([{ id: "run", sessionId: "s", startedAt: started, createdAt: started }]);
        mocks.session.mockResolvedValue({ state: "idle", goal: null, costUsd: 3 });
        await followCodeRuns(started);
        expect(settleRun).toHaveBeenCalledWith("run", { ok: true, costUsd: 3 }, started);
    });
});
