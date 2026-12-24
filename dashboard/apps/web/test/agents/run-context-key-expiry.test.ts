// @vitest-environment node
/**
 * A run's model key counts from when the run started, not from when it was asked
 * for: one that waited in the queue longer than the ceiling still gets all of it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const HOUR = 60 * 60_000;
const run = vi.hoisted(() => ({
    state: "queued",
    startedAt: null as Date | null,
    createdAt: new Date(0)
}));
const endpointFor = vi.hoisted(() => vi.fn(async (_input: { startedAt: Date }) => null));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: {
            findUnique: async () => ({
                enabled: true,
                ownerId: "owner-1",
                repoFullName: "acme/widgets"
            })
        },
        agentRun: {
            findUnique: async () => ({
                ...run,
                mode: null,
                model: "fixture",
                trigger: "manual",
                instructions: ""
            })
        }
    }
}));
vi.mock("@/lib/agents/agent-auth", () => ({
    authenticateRun: async () => ({
        runId: "run-1",
        repoId: "repo-1",
        repoFullName: "acme/widgets"
    })
}));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example" }));
vi.mock("@/lib/agents/repo-model-resolve", () => ({ resolveRepoModel: vi.fn() }));
vi.mock("@/lib/agents/agent-run-context", () => ({ buildRunContext: async () => ({}) }));
vi.mock("@/lib/agents/run-model-key", () => ({ runEndpointFor: endpointFor }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    policyForRepo: async () => ({ gate: "off" })
}));
vi.mock("@/lib/agents/review-gate", async () => ({
    reviewSettingsFor: async () => (await import("@polaris/core")).DEFAULT_REVIEW
}));
vi.mock("@/lib/agents/agent-run-service", () => ({
    issueRunToken: async () => "token",
    markRunStarted: async () => undefined
}));

import { GET } from "@/app/api/agents/repo/[owner]/[repo]/run-context/route";

async function keyStart(): Promise<number> {
    const response = await GET(new Request("https://polaris.example/"), {
        params: Promise.resolve({ owner: "acme", repo: "widgets" })
    });
    expect(response.status).toBe(200);
    return endpointFor.mock.calls[0]![0].startedAt.getTime();
}

beforeEach(() => {
    endpointFor.mockClear();
    run.createdAt = new Date(Date.now() - 3 * HOUR);
});

describe("the key of a run that queued longer than its ceiling", () => {
    it("counts from now for a run that is only now starting", async () => {
        run.state = "queued";
        run.startedAt = null;
        expect(Date.now() - (await keyStart())).toBeLessThan(HOUR / 60);
    });

    it("counts from the recorded start once it is running", async () => {
        run.state = "running";
        run.startedAt = new Date(Date.now() - HOUR / 2);
        expect(await keyStart()).toBe(run.startedAt.getTime());
    });
});
