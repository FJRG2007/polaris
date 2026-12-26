/**
 * What the list of runs asks the database for: only this person's, narrowed and
 * paged there, with each run's model, provider and pool named.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    findMany: vi.fn(),
    updateMany: vi.fn(async () => ({ count: 1 })),
    token: vi.fn(async (): Promise<string | null> => "token")
}));
vi.mock("@polaris/db", () => ({
    prisma: { agentRun: { findMany: mocks.findMany, updateMany: mocks.updateMany } }
}));
vi.mock("@/lib/agents/repo-model-service", () => ({
    catalogFacts: async () => ({ names: { "openrouter/fixture-model": "Fixture Model" } })
}));
vi.mock("@/lib/github-service", () => ({ githubAppInstallationToken: mocks.token }));
vi.mock("@/lib/agents/agent-run-service", () => ({ RUN_TITLE_MAX: 300 }));

import { reviewRunsPage, runsQuerySchema } from "@/lib/code-review/runs";

const ID = "0190c6a0-0000-7000-8000-000000000001";
const OTHER = "0190c6a0-0000-7000-8000-000000000002";
const ask = (over: Record<string, unknown> = {}) =>
    runsQuerySchema.parse({ cursor: null, ...over });
const row = (over: Record<string, unknown> = {}) => ({
    id: ID,
    repoId: "repo-1",
    trigger: "pr.opened",
    execution: "runners",
    state: "failed",
    model: "openrouter/fixture-model",
    accountName: "Work key",
    title: "Add the export button",
    issueNumber: null,
    prNumber: 7,
    githubRunId: null,
    createdAt: new Date("2026-12-22T10:00:00Z"),
    startedAt: null,
    finishedAt: null,
    failureKind: "provider-billing",
    error: null,
    gateSteps: null,
    repo: { repoFullName: "acme/app", pool: { name: "Office machines" } },
    ...over
});

beforeEach(() => {
    vi.clearAllMocks();
    mocks.findMany.mockResolvedValue([row()]);
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ title: "Read from GitHub" }))
    );
});

describe("one page of runs", () => {
    it("names the pool, the model and the provider", async () => {
        const { items, next } = await reviewRunsPage("user-1", undefined, ask());
        expect(next).toBeNull();
        expect(items[0]).toMatchObject({
            poolName: "Office machines",
            model: "Fixture Model",
            provider: { name: "OpenRouter" },
            accountName: "Work key",
            number: 7,
            isPull: true
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it("asks for one row more than it shows to know whether there is a next page", async () => {
        mocks.findMany.mockResolvedValue([row(), row({ id: OTHER })]);
        const page = await reviewRunsPage("user-1", undefined, ask({ limit: 1 }));
        expect(page.items).toHaveLength(1);
        expect(page.next).toBe(ID);
        expect(mocks.findMany.mock.calls[0]?.[0]).toMatchObject({ take: 2 });
    });

    it("never reads past the owner, whatever it is narrowed by", async () => {
        for (const over of [{}, { runId: OTHER }, { repoId: OTHER, state: "active", query: "#7" }])
            await reviewRunsPage("user-1", undefined, ask(over));
        for (const [asked] of mocks.findMany.mock.calls)
            expect(asked.where.repo).toMatchObject({ ownerId: "user-1" });
        expect(mocks.findMany.mock.calls[2]?.[0].where).toMatchObject({
            repoId: OTHER,
            state: { in: ["queued", "running"] },
            OR: expect.arrayContaining([{ prNumber: 7 }])
        });
    });

    it("fills in the title of an older run behind the page, once", async () => {
        const old = row({ title: null, prNumber: 41, repoId: "repo-old" });
        mocks.findMany.mockResolvedValue([old]);
        await reviewRunsPage("user-1", undefined, ask());
        await reviewRunsPage("user-1", undefined, ask());
        await vi.waitFor(() => expect(mocks.updateMany).toHaveBeenCalled());
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(mocks.updateMany).toHaveBeenCalledWith({
            where: {
                repoId: "repo-old",
                title: null,
                OR: [{ prNumber: 41 }, { issueNumber: 41 }]
            },
            data: { title: "Read from GitHub" }
        });
    });

    it("refuses a query that is not one", () => {
        expect(runsQuerySchema.safeParse({ cursor: "1 OR 1=1" }).success).toBe(false);
        expect(runsQuerySchema.safeParse({ cursor: null, limit: 5000 }).success).toBe(false);
    });
});
