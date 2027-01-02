/**
 * Giving a task to an agent sends the model picked from a source, and the
 * server works out the tool from this person's own sources - as Polar Code
 * does - never from a tool the client named.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PLAN = "0190c6a0-0000-7000-8000-0000000000a1";

const state = vi.hoisted(() => ({
    startedWith: null as unknown,
    agents: true,
    finish: vi.fn(async () => undefined)
}));

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "u1", isAdmin: false }),
    requirePermission: async () => ({ id: "u1", isAdmin: false }),
    sessionCan: async () => state.agents
}));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => `t:${key}`
}));
vi.mock("@/lib/agents/agent-readiness", () => ({
    agentOptionsFor: async () => [
        {
            key: `claude:${PLAN}`,
            cli: "claude",
            label: "Claude Code",
            vendor: "Anthropic",
            docs: "",
            readiness: "ready",
            accountId: PLAN,
            account: "me@example.test",
            mine: true,
            machine: false,
            apiKey: false,
            env: "CLAUDE_CODE_OAUTH_TOKEN",
            missing: []
        }
    ]
}));
vi.mock("@/components/agents/sessions/actions", () => ({
    startSessionAction: async (input: unknown) => {
        state.startedWith = input;
        return { id: "started" };
    }
}));

// Reading and setting up repositories is test/agents/reachable-repos.test.ts.
vi.mock("@/lib/agents/reachable-repos", () => ({}));
vi.mock("@/lib/agents/pick-repo", () => ({
    pickedRepo: async (_owner: string, ref: string) =>
        ref === "github:acme/new"
            ? { id: "44444444-4444-4444-8444-444444444444" }
            : ref === "github:acme/closed"
              ? { error: "GitHub says no" }
              : ref === BODY.repoId
                ? { id: ref }
                : null
}));
vi.mock("@/lib/agents/session-finish", () => ({ startFinish: state.finish }));

// The rest of Tasks' server graph is not reached here.
for (const path of [
    "next/cache",
    "@polaris/db",
    "@/lib/tasks/access",
    "@/lib/tasks/live",
    "@/lib/tasks/refusal",
    "@/lib/tasks/task-detail-service",
    "@/lib/orgs/org-service",
    "@/lib/tasks/doc-service",
    "@/lib/tasks/time-service",
    "@/lib/audit-service",
    "@/lib/workspace-scope",
    "@/lib/tasks/task-service",
    "@/lib/tasks/view-service",
    "@/lib/tasks/form-service",
    "@/lib/tasks/space-service",
    "@/lib/tasks/share-service",
    "@/lib/tasks/commit-service",
    "@/lib/tasks/attachment-service",
    "@/lib/tasks/planning-service",
    "@/lib/tasks/automation-service"
]) {
    vi.doMock(path, () => ({}));
}

const { handTaskToAgentAction } = await import("@/app/(app)/tasks/actions");

const BODY = {
    repoId: "22222222-2222-4222-8222-222222222222",
    title: "T-1 Fix the login form",
    place: "local",
    hostId: null,
    baseRef: "",
    prompt: "Fix it",
    taskId: "33333333-3333-4333-8333-333333333333"
};

beforeEach(() => {
    state.startedWith = null;
    state.finish.mockClear();
});

describe("handTaskToAgentAction", () => {
    it("resolves the tool from the picked source and ignores one the client named", async () => {
        expect(
            await handTaskToAgentAction({
                ...BODY,
                cli: "cursor",
                pick: { source: `account:${PLAN}`, provider: "anthropic", model: null }
            })
        ).toEqual({ id: "started" });
        expect(state.startedWith).toMatchObject({
            ...BODY,
            cli: "claude",
            accountId: PLAN,
            useMachineLogin: false,
            modelChoice: null
        });
        expect(state.startedWith).not.toHaveProperty("pick");
    });

    it("starts on a repository that was never set up, and says why one cannot be", async () => {
        const pick = { source: `account:${PLAN}`, provider: "anthropic", model: null };
        expect(await handTaskToAgentAction({ ...BODY, pick, repoId: "github:acme/new" })).toEqual({
            id: "started"
        });
        expect(state.startedWith).toMatchObject({ repoId: "44444444-4444-4444-8444-444444444444" });
        state.startedWith = null;
        expect(await handTaskToAgentAction({ ...BODY, pick, repoId: "github:acme/closed" })).toEqual({
            error: "GitHub says no"
        });
        expect(
            await handTaskToAgentAction({ ...BODY, pick, repoId: "55555555-5555-4555-8555-555555555555" })
        ).toEqual({ error: "t:errors.agentRunNoRepo" });
        expect(state.startedWith).toBeNull();
    });

    it("refuses an account without Agents, in Tasks' words, starting nothing", async () => {
        state.agents = false;
        expect(await handTaskToAgentAction({ ...BODY, pick: null })).toEqual({
            error: "t:errors.agentRunNotAllowed"
        });
        state.agents = true;
        expect(state.startedWith).toBeNull();
    });

    it("refuses a pick that is not this person's or does not validate, starting nothing", async () => {
        expect(
            await handTaskToAgentAction({ ...BODY, pick: { source: "account:someone-else" } })
        ).toEqual({ error: "t:code.noSource" });
        expect(await handTaskToAgentAction({ ...BODY, pick: { source: 42 } })).toEqual({
            error: "t:code.noSource"
        });
        expect(state.startedWith).toBeNull();
    });

    it("leaves the session to finish on its own when asked, and never on a value it does not know", async () => {
        const pick = { source: `account:${PLAN}`, provider: "anthropic", model: null };
        await handTaskToAgentAction({ ...BODY, pick, finish: "merge" });
        expect(state.finish).toHaveBeenCalledExactlyOnceWith("started", "merge", "Fix it");
        expect(state.startedWith).not.toHaveProperty("finish");
        state.finish.mockClear();
        await handTaskToAgentAction({ ...BODY, pick, finish: null });
        await handTaskToAgentAction({ ...BODY, pick, finish: "force-push" });
        expect(state.finish).not.toHaveBeenCalled();
    });
});
