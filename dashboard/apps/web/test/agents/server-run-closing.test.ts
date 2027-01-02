/**
 * How a server run ends, read from its container.
 *
 * Nothing reports a server run's end but the container it ran in, so a review
 * that was posted used to be closed as failed, with an alert on the bell.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    state: string;
    execution: string;
    containerId: string | null;
    createdAt: Date;
    startedAt: Date | null;
    error?: string | null;
    failureKind?: string | null;
    tokenHash?: string | null;
}

const mocks = vi.hoisted(() => ({
    rows: [] as unknown[],
    log: "",
    container: "stopped",
    fallback: vi.fn(async (_runId: string) => ({})),
    notice: vi.fn(async (_runId: string, _state: string) => undefined),
    composeUp: vi.fn(async () => undefined),
    composeDown: vi.fn(async (_project: string) => undefined),
    signals: [] as (AbortSignal | undefined)[]
}));

vi.mock("@polaris/db", () => {
    interface Where {
        id?: string;
        state: { in: string[] };
        containerId?: { not: null };
        startedAt?: { lt: Date };
        createdAt?: { lt: Date };
    }
    const found = (where: Where) =>
        (mocks.rows as Row[]).filter(
            (row) =>
                (!where.id || row.id === where.id) &&
                where.state.in.includes(row.state) &&
                (!where.containerId || row.containerId !== null) &&
                (!where.startedAt ||
                    (row.startedAt !== null && row.startedAt < where.startedAt.lt)) &&
                (!where.createdAt || row.createdAt < where.createdAt.lt)
        );
    return {
        prisma: {
            agentRun: {
                findUnique: async ({ where }: { where: { id: string } }) =>
                    (mocks.rows as Row[]).find((row) => row.id === where.id) ?? null,
                findMany: async ({ where }: { where: Where }) => found(where),
                updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
                    const rows = found(where);
                    rows.forEach((row) => Object.assign(row, data));
                    return { count: rows.length };
                }
            }
        }
    };
});
vi.mock("@/lib/agents/agent-fallback", () => ({ considerFallback: mocks.fallback }));
vi.mock("@/lib/agents/agent-notices", () => ({ noticeRunFinished: mocks.notice }));
// Closing a run reports its status on the pull request without waiting for it.
// Left real, that loaded GitHub and logged its failure after the file had
// finished, which vitest reports as an error in whichever shard ran it.
vi.mock("@/lib/agents/run-status-comment", () => ({
    reportRunStatus: vi.fn(async () => undefined)
}));
vi.mock("@/lib/rules/enforce", () => ({ enforcePull: vi.fn(async () => undefined) }));
// Starting a run clears finished containers first. Real, it reached the database
// mock for a table it does not have and logged that while the file was closing.
vi.mock("@/lib/agents/leftover-containers", () => ({
    reapLeftoverContainers: vi.fn(async () => undefined)
}));
vi.mock("@/lib/agents/server-run-slots", () => ({
    startWaitingServerRuns: vi.fn(async () => new Map())
}));
// Plan-limit holds have their own suite (`limit-hold.test.ts`).
vi.mock("@/lib/agents/limit-hold", () => ({ holdRefusedRun: async () => false }));
vi.mock("@/lib/domain-service", () => ({
    appBaseUrl: vi.fn(async () => "https://polaris.example")
}));
vi.mock("@/lib/github-service", () => ({
    cloneAuthHeader: vi.fn(() => "header"),
    githubAppInstallationToken: vi.fn(async () => "token")
}));
vi.mock("@/lib/agents/run-token", () => ({
    runRepository: async () => ({ id: "repo-1", repoFullName: "acme/widgets", push: "enabled" }),
    linkedRepositories: async () => [],
    linkedReadToken: async () => null
}));
vi.mock("@/lib/agents/repository-token", () => ({ repositoryToken: async () => "ghs_test" }));
vi.mock("@/lib/deploy/ports-hostd", () => ({
    HostdPorts: class {
        public constructor(signal?: AbortSignal) {
            mocks.signals.push(signal);
        }
        public composeUp = mocks.composeUp;
        public composeDown = mocks.composeDown;
        public containerState = async () => {
            if (mocks.container === "unanswered") throw new Error("no answer");
            return mocks.container;
        };
        public logs = async (_ref: string, onData: (chunk: Buffer) => void) =>
            onData(Buffer.from(mocks.log));
    }
}));

import { START_TIMEOUT_MS } from "@/lib/agents/session-start-deadline";
import { closeDeadServerRuns, issueRunToken } from "@/lib/agents/agent-run-service";
import { RUN_START_TIMED_OUT, startServerRun } from "@/lib/agents/agent-server-executor";

const HOUR = 60 * 60 * 1000;

function add(startedMsAgo: number): Row {
    const row: Row = {
        id: "run-1",
        state: "running",
        execution: "server",
        containerId: "polaris-agent-run-1",
        createdAt: new Date(Date.now() - 2 * HOUR),
        startedAt: new Date(Date.now() - startedMsAgo)
    };
    mocks.rows.push(row);
    return row;
}

beforeEach(() => {
    mocks.rows.length = 0;
    mocks.signals.length = 0;
    mocks.log = "";
    mocks.container = "stopped";
    vi.clearAllMocks();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("a server run whose container stopped", () => {
    it("is closed as succeeded when its log says it finished", async () => {
        const row = add(HOUR);
        mocks.log = "working\n2026-01-02T03:04:05.000000000Z \u00bb Task complete.\n";
        expect(await closeDeadServerRuns()).toBe(1);
        expect(row).toMatchObject({ state: "succeeded", error: null });
        expect(mocks.notice.mock.calls).toEqual([["run-1", "succeeded"]]);
    });

    it("is closed as failed with the cause its log ends on", async () => {
        const row = add(HOUR);
        mocks.log =
            "\u00bb Task complete.\n2026-01-02T03:04:06.000000000Z ::error::run failed: lost the result\n";
        expect(await closeDeadServerRuns()).toBe(1);
        expect(row).toMatchObject({
            state: "failed",
            error: "The run stopped before it reported: run failed: lost the result"
        });
        expect(mocks.notice.mock.calls).toEqual([["run-1", "failed"]]);
    });

    it("keeps the reason the run gave, and tries the next model", async () => {
        const row = add(HOUR);
        Object.assign(row, {
            error: "Your credit balance is too low.",
            failureKind: "provider-billing"
        });
        mocks.log = "::error::run failed: agent execution failed\n";
        expect(await closeDeadServerRuns()).toBe(1);
        expect(row).toMatchObject({
            state: "failed",
            error: "Your credit balance is too low.",
            failureKind: "provider-billing"
        });
        expect(mocks.fallback.mock.calls).toEqual([["run-1"]]);
    });

    it("is not a success when the run said it failed", async () => {
        const row = add(HOUR);
        row.failureKind = "rate-ceiling";
        mocks.log = "2026-01-02T03:04:05.000000000Z \u00bb Task complete.\n";
        await closeDeadServerRuns();
        expect(row).toMatchObject({ state: "failed", failureKind: "rate-ceiling" });
    });

    it("is left alone seconds after it started, however long it waited", async () => {
        const row = add(5000);
        expect(await closeDeadServerRuns()).toBe(0);
        expect(row.state).toBe("running");
    });

    it("is left alone while the container is still up", async () => {
        const row = add(HOUR);
        mocks.container = "running";
        expect(await closeDeadServerRuns()).toBe(0);
        expect(row.state).toBe("running");
    });
});

describe("a server run whose container hangs past its time limit", () => {
    beforeEach(() => {
        mocks.container = "running";
        mocks.composeDown.mockImplementation(async () => {
            mocks.container = "gone";
            mocks.log = "";
        });
    });

    it("is stopped and closed as succeeded when it had delivered its result", async () => {
        const row = add(2 * HOUR);
        mocks.log = "2026-01-02T03:04:05.000000000Z \u00bb Task complete.\n";
        await Promise.all([closeDeadServerRuns(), closeDeadServerRuns()]);
        expect(mocks.composeDown.mock.calls).toEqual([["polaris-agent-run-1"]]);
        expect(row).toMatchObject({ state: "succeeded", error: null });
    });

    it("is stopped and closed as failed when it had not", async () => {
        const row = add(2 * HOUR);
        mocks.log = "2026-01-02T03:04:05.000000000Z still working\n";
        expect(await closeDeadServerRuns()).toBe(1);
        expect(mocks.composeDown).toHaveBeenCalledTimes(1);
        expect(row).toMatchObject({
            state: "failed",
            error: "The run was still going past its time limit, so Polaris stopped it."
        });
    });

    it("is left alone when the engine does not answer", async () => {
        const row = add(2 * HOUR);
        mocks.container = "unanswered";
        expect(await closeDeadServerRuns()).toBe(0);
        expect(row.state).toBe("running");
        expect(mocks.composeDown).not.toHaveBeenCalled();
    });
});

describe("a server run's credential", () => {
    it("is never stored on a run that has ended", async () => {
        const row = add(HOUR);
        await issueRunToken("run-1");
        expect(row.tokenHash).toEqual(expect.any(String));
        Object.assign(row, { state: "cancelled", tokenHash: null });
        await issueRunToken("run-1");
        expect(row.tokenHash).toBeNull();
    });
});

describe("who writes a server run's failure on GitHub", () => {
    it("is Polaris's status comment only where the run has a pull request", async () => {
        const env = async (prNumber: number | null) => {
            // Stopped once the container is asked for: only its environment matters.
            mocks.composeUp.mockClear();
            mocks.composeUp.mockRejectedValueOnce(new Error("asked"));
            await expect(
                startServerRun({
                    runId: "run-1",
                    runToken: "t",
                    repoId: "repo-1",
                    repoFullName: "acme/widgets",
                    prompt: "",
                    prNumber
                })
            ).rejects.toThrow("asked");
            const [spec] = mocks.composeUp.mock.calls[0] as unknown as [
                { services: { env: Record<string, string> }[] }
            ];
            return spec.services[0]!.env;
        };
        expect((await env(7)).POLARIS_STATUS_COMMENT).toBe("1");
        expect(await env(null)).not.toHaveProperty("POLARIS_STATUS_COMMENT");
    }, 30_000);
});

describe("a container that never comes up", () => {
    it("is given up on, and the daemon's command ended", async () => {
        vi.useFakeTimers();
        mocks.composeUp.mockImplementationOnce(() => new Promise<undefined>(() => {}));
        const started = startServerRun({
            runId: "run-1",
            runToken: "t",
            repoId: "repo-1",
            repoFullName: "acme/widgets",
            prompt: ""
        });
        const refused = expect(started).rejects.toThrow(RUN_START_TIMED_OUT);
        await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
        await refused;
        expect(mocks.signals[0]?.aborted).toBe(true);
    });
});
