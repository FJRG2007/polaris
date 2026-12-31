/**
 * The `polaris-agent` check of a reviewed commit: opened when a review is asked
 * for, ended however the run ends, and a commit status where the App may not
 * write checks.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    repoId: string;
    prNumber: number | null;
    headSha: string | null;
    mode: string | null;
    trigger: string;
    state: string;
    startedAt: Date | null;
    heldUntil: Date | null;
    error: string | null;
    failureKind: string | null;
    report: string | null;
    repo: { repoFullName: string };
}

const mocks = vi.hoisted(() => ({
    rows: [] as Row[],
    checks: [] as Record<string, unknown>[],
    statuses: [] as Record<string, unknown>[],
    checkStatus: 201
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                mocks.rows.find((row) => row.id === where.id) ?? null,
            findFirst: async ({ where }: { where: { headSha: string } }) =>
                [...mocks.rows].reverse().find((row) => row.headSha === where.headSha) ?? null,
            updateMany: vi.fn()
        }
    }
}));
vi.mock("@/lib/github-service", () => ({
    githubAppInstallationToken: async () => "token",
    publishCheck: async (input: Record<string, unknown>) => {
        mocks.checks.push(input);
        return { id: "1", status: mocks.checkStatus };
    },
    publishCommitStatus: async (input: Record<string, unknown>) => {
        mocks.statuses.push(input);
        return { id: null, status: 201 };
    }
}));
vi.mock("@/lib/domain-service", () => ({ publicAppUrl: async () => "https://polaris.example" }));
vi.mock("@/lib/agents/run-status-comment", () => ({
    publicRunReason: (error: string | null) => error
}));

import { moveRunCheck, reportRunCheck } from "@/lib/agents/run-check";

const HEAD = "a".repeat(40);

function run(patch: Partial<Row> = {}): Row {
    const row: Row = {
        id: "run-1",
        repoId: "repo-1",
        prNumber: 7,
        headSha: HEAD,
        mode: "Review",
        trigger: "pr.opened",
        state: "queued",
        startedAt: null,
        heldUntil: null,
        error: null,
        failureKind: null,
        report: null,
        repo: { repoFullName: "acme/app" },
        ...patch
    };
    mocks.rows.push(row);
    return row;
}

beforeEach(() => {
    mocks.rows.length = 0;
    mocks.checks.length = 0;
    mocks.statuses.length = 0;
    mocks.checkStatus = 201;
});

describe("the check of a reviewed commit", () => {
    it("is in progress while the run is, with a link to the run", async () => {
        run({ state: "running" });
        await reportRunCheck("run-1");
        expect(mocks.checks[0]).toMatchObject({
            name: "polaris-agent",
            sha: HEAD,
            status: "in_progress",
            summary: "Review in progress",
            detailsUrl: "https://polaris.example/polar/code-review/runs?run=run-1"
        });
    });

    it.each([
        ["succeeded", null, "success"],
        ["succeeded", { review: { reviewId: 1, hasFindings: true } }, "neutral"],
        ["failed", null, "failure"],
        ["cancelled", null, "cancelled"]
    ])("ends a %s run", async (state, report, conclusion) => {
        run({ state, report: report && JSON.stringify(report) });
        await reportRunCheck("run-1");
        expect(mocks.checks[0]).toMatchObject({ status: "completed", conclusion });
    });

    it("says what the newest run of the commit says, not an older one", async () => {
        run({ state: "cancelled" });
        run({ id: "run-2", state: "running" });
        await reportRunCheck("run-1");
        expect(mocks.checks[0]).toMatchObject({ status: "in_progress" });
        expect(mocks.checks[0]!.detailsUrl).toContain("run=run-2");
    });

    it("writes a commit status where the App may not write checks", async () => {
        mocks.checkStatus = 403;
        run({ state: "failed", error: "Out of credit." });
        await reportRunCheck("run-1");
        expect(mocks.statuses[0]).toMatchObject({
            context: "polaris-agent",
            state: "failure",
            description: "Review failed. Out of credit."
        });
    });

    it("ends the line left on the commit a run moved off", async () => {
        run({ state: "running" });
        const older = "b".repeat(40);
        await moveRunCheck("run-1", older);
        expect(mocks.checks[0]).toMatchObject({
            sha: older,
            status: "completed",
            conclusion: "neutral",
            onlyExisting: true
        });
        expect(mocks.checks[1]).toMatchObject({ sha: HEAD, status: "in_progress" });
    });

    it("is not written for a run that reviews nothing", async () => {
        run({ mode: "Build", trigger: "mention" });
        await reportRunCheck("run-1");
        expect(mocks.checks).toHaveLength(0);
    });
});
