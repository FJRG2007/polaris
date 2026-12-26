/**
 * One GitHub delivery starts one run: the second time it is sent, the run it
 * asks for is already there and nothing is handed to an executor.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    rows: new Set<string>(),
    startWaitingServerRuns: vi.fn(async () => new Map())
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            create: async ({ data }: { data: { id?: string } }) => {
                const id = data.id ?? `run-${mocks.rows.size}`;
                if (mocks.rows.has(id)) throw Object.assign(new Error("taken"), { code: "P2002" });
                mocks.rows.add(id);
                return { id };
            }
        }
    }
}));
vi.mock("@/lib/agents/actions-queue", () => ({ effectiveExecution: async () => "server" }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: vi.fn(), publicAppUrl: vi.fn() }));
vi.mock("@/lib/github-service", () => ({ githubAppInstallationToken: vi.fn() }));
vi.mock("@/lib/agents/server-run-slots", () => ({
    startWaitingServerRuns: mocks.startWaitingServerRuns
}));
vi.mock("@/lib/agents/run-account", () => ({ runAccountName: async () => null }));
vi.mock("@/lib/agents/repo-model-resolve", () => ({
    resolveRepoModel: async () => "fixture/model"
}));
vi.mock("@/lib/agents/repo-model", () => ({ isInstanceModel: () => false }));
vi.mock("@/lib/agents/agent-usage-limits", () => ({
    checkUsageLimits: async () => ({ allowed: true })
}));
vi.mock("@/lib/agents/agent-pause", () => ({
    pauseStops: () => false,
    readAgentPause: async () => null
}));
vi.mock("@/lib/agents/agent-workflow", () => ({}));

import { deliveryRunId } from "@/lib/agents/delivery-run";
import { dispatchRun, type DispatchInput } from "@/lib/agents/agent-dispatch";

const input = (id: string | null): DispatchInput => ({
    repo: {
        id: "repo-1",
        ownerId: "owner-1",
        repoFullName: "acme/app",
        execution: "server",
        poolId: null,
        model: "fixture/model",
        installationId: "1"
    },
    id,
    trigger: "pr.opened",
    prompt: "Review pull request #7."
});

beforeEach(() => {
    mocks.rows.clear();
    mocks.startWaitingServerRuns.mockClear();
});

describe("a delivery sent twice", () => {
    it("starts one run, even when both arrive at once", async () => {
        const id = deliveryRunId("delivery-1", "repo-1", "review");
        const results = await Promise.all([dispatchRun(input(id)), dispatchRun(input(id))]);
        expect(results).toEqual([{ runId: id }, {}]);
        expect(await dispatchRun(input(id))).toEqual({});
        expect(mocks.startWaitingServerRuns).toHaveBeenCalledTimes(1);
    });

    it("starts every run nothing claims", async () => {
        expect(deliveryRunId(null, "repo-1", "review")).toBeNull();
        await dispatchRun(input(null));
        await dispatchRun(input(null));
        expect(mocks.startWaitingServerRuns).toHaveBeenCalledTimes(2);
    });
});
