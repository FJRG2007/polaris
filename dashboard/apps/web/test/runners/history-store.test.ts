/** The store keeps one row per run attempt and job, however often it is told. */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Rows = Map<string, Record<string, unknown>>;

const mocks = vi.hoisted(() => {
    const runs = new Map<string, Record<string, unknown>>();
    const jobs = new Map<string, Record<string, unknown>>();
    return { runs, jobs, served: { value: true } };
});

function upsert(rows: Rows, unique: string) {
    return async ({ where, create, update }: { where: Record<string, object>; create: object; update: object }) => {
        const key = Object.values(where[unique] as object).join(":");
        const held = rows.get(key);
        rows.set(key, held ? { ...held, ...update } : { ...create });
    };
}

vi.mock("@polaris/db", () => ({
    prisma: {
        runnerPoolTarget: {
            findMany: async () => (mocks.served.value ? [{ pool: { ownerId: "owner-1" } }] : [])
        },
        runnerHistoryRun: { upsert: upsert(mocks.runs, "repoKey_runId_attempt"), deleteMany: async () => ({}) },
        runnerHistoryJob: { upsert: upsert(mocks.jobs, "repoKey_jobId"), deleteMany: async () => ({}) },
        runnerNotice: { deleteMany: async () => ({}) },
        runnerTestScan: { deleteMany: async () => ({}) },
        runnerTestCase: { deleteMany: async () => ({}) }
    }
}));
vi.mock("@/lib/runners/notices", () => ({ onRunFinished: vi.fn(), onRunWaiting: vi.fn() }));
vi.mock("@/lib/runners/ci-repos", () => ({ github: vi.fn() }));

const webhook = await import("@/lib/runners/history-webhook");

const repository = { full_name: "octo/app", default_branch: "main" };
const runPayload = {
    action: "completed",
    repository,
    workflow_run: {
        id: 20_000_000_001,
        name: "CI",
        head_branch: "main",
        head_sha: "abc",
        event: "push",
        conclusion: "timed_out",
        created_at: "2026-01-01T10:00:00Z",
        run_started_at: "2026-01-01T10:00:05Z",
        updated_at: "2026-01-01T10:02:05Z"
    }
};
const jobPayload = {
    action: "completed",
    repository,
    workflow_job: {
        id: 5,
        run_id: 20_000_000_001,
        name: "build",
        status: "completed",
        conclusion: "success",
        labels: ["self-hosted"],
        runner_name: "polaris-a",
        created_at: "2026-01-01T10:00:00Z",
        started_at: "2026-01-01T10:00:30Z",
        completed_at: "2026-01-01T10:01:30Z"
    }
};

beforeEach(() => {
    mocks.runs.clear();
    mocks.jobs.clear();
    mocks.served.value = true;
});

describe("the run history", () => {
    it("is unchanged by a redelivery", async () => {
        for (let delivery = 0; delivery < 2; delivery += 1) {
            await webhook.onWorkflowRun(runPayload);
            await webhook.onWorkflowJob(jobPayload);
        }
        expect(mocks.runs.size).toBe(1);
        expect(mocks.jobs.size).toBe(1);
        expect([...mocks.runs.values()][0]).toMatchObject({
            conclusion: "failure",
            durationMs: 120_000,
            day: "2026-01-01"
        });
        expect([...mocks.jobs.values()][0]).toMatchObject({ own: true, waitMs: 30_000, durationMs: 60_000 });
    });

    it("keeps nothing of a repository no pool serves", async () => {
        mocks.served.value = false;
        await webhook.onWorkflowRun(runPayload);
        await webhook.onWorkflowJob(jobPayload);
        expect(mocks.runs.size + mocks.jobs.size).toBe(0);
    });

    it("ignores a run that has not finished", async () => {
        await webhook.onWorkflowRun({ ...runPayload, action: "requested" });
        expect(mocks.runs.size).toBe(0);
    });
});
