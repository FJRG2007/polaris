/**
 * A repository left on Automatic runs on a model: the one its owner's first
 * connected provider serves, settled when the run starts so the run row, the
 * run context and the fallback chain all name it - and a deployment with no
 * key says so instead of starting a run with no model.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ providers: ["anthropic"] as string[], created: [] as string[] }));

vi.mock("@polaris/db", () => ({ prisma: { agentRepo: { update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 0 })) } } }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: vi.fn(async () => null),
    setSetting: vi.fn()
}));
vi.mock("@/lib/domain-service", () => ({
    appBaseUrl: vi.fn(async () => "https://polaris.example")
}));
vi.mock("@/lib/github-service", () => ({ githubAppInstallationToken: vi.fn(async () => "token") }));
vi.mock("@/lib/agents/server-run-slots", () => ({
    startWaitingServerRuns: vi.fn(async () => new Map())
}));
vi.mock("@/lib/agents/agent-server-executor", () => ({
    startServerRun: vi.fn(async () => undefined)
}));
vi.mock("@/lib/agents/agent-usage-limits", () => ({
    checkUsageLimits: vi.fn(async () => ({ allowed: true }))
}));
vi.mock("@/lib/agents/model-keys", () => ({ providersFor: async () => state.providers }));
vi.mock("@/lib/agents/model-default", () => ({
    firstModelOf: (providers: string[]) => (providers[0] ? `${providers[0]}/fixture-model` : "")
}));
vi.mock("@/lib/agents/agent-run-service", () => ({
    createAgentRun: vi.fn(async (input: { model: string }) => {
        state.created.push(input.model);
        return { id: `run-${state.created.length}`, token: "t" };
    }),
    finishAgentRun: vi.fn(async () => true)
}));
vi.mock("@/lib/agents/agent-workflow", () => ({
    AGENT_WORKFLOW_PATH: ".github/workflows/polaris-agent.yml",
    installWorkflow: vi.fn(),
    renderWorkflow: vi.fn(),
    resolveRunsOn: vi.fn()
}));

import { dispatchRun } from "@/lib/agents/agent-dispatch";
import { resolveRepoModel } from "@/lib/agents/repo-model-resolve";
import { AUTOMATIC_REPO_MODEL, isAutomaticRepoModel } from "@/lib/agents/repo-model";

const repo = {
    id: "repo-1",
    ownerId: "owner-1",
    repoFullName: "acme/app",
    execution: "server",
    poolId: null,
    model: AUTOMATIC_REPO_MODEL,
    installationId: "1"
};

beforeEach(() => {
    state.providers = ["anthropic"];
    state.created.length = 0;
});

describe("Automatic", () => {
    it("is the stored word, or nothing at all", () => {
        expect(isAutomaticRepoModel("auto")).toBe(true);
        expect(isAutomaticRepoModel(" Auto ")).toBe(true);
        expect(isAutomaticRepoModel("")).toBe(true);
        expect(isAutomaticRepoModel("anthropic/claude-opus")).toBe(false);
    });

    it("leaves a named model alone and resolves Automatic to the first connected provider", async () => {
        expect(await resolveRepoModel("owner-1", "openai/gpt-fixture")).toBe("openai/gpt-fixture");
        expect(await resolveRepoModel("owner-1", "auto")).toBe("anthropic/fixture-model");
        state.providers = ["groq", "anthropic"];
        expect(await resolveRepoModel("owner-1", "auto")).toBe("groq/fixture-model");
    });

    it("starts the run on the model it resolved to, never on the word", async () => {
        const result = await dispatchRun({ repo, trigger: "manual", prompt: "hello" });
        expect(result.error).toBeUndefined();
        expect(state.created).toEqual(["anthropic/fixture-model"]);
    });

    it("refuses to start a run with no model when no provider is connected", async () => {
        state.providers = [];
        const result = await dispatchRun({ repo, trigger: "manual", prompt: "hello" });
        expect(result.runId).toBeUndefined();
        expect(result.error).toMatch(/no AI provider/i);
        expect(state.created).toEqual([]);
    });

    it("keeps a repository's own model as it is", async () => {
        await dispatchRun({
            repo: { ...repo, model: "openai/gpt-fixture" },
            trigger: "manual",
            prompt: "x"
        });
        expect(state.created).toEqual(["openai/gpt-fixture"]);
    });
});
