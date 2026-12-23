/**
 * Server runs share the box a few at a time.
 *
 * Every pull request event started its run at once, so a handful of pushes put
 * five or six checkouts and agents on the machine Polaris serves from together:
 * the load spiked, the dashboard stopped answering and the model's plan refused
 * the burst. Past the limit a run stays queued in the database and starts when
 * a slot frees.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Repo {
    ownerId: string;
    enabled: boolean;
    repoFullName: string;
}

interface Run {
    id: string;
    repoId: string;
    prompt: string;
    trigger: string;
    execution: string;
    state: string;
    containerId: string | null;
    startedAt: Date | null;
    createdAt: Date;
    repo: Repo;
}

const state = vi.hoisted(() => ({
    runs: [] as unknown[],
    paused: new Set<string>(),
    containers: new Map<string, "running" | "stopped" | null>(),
    locks: [] as string[],
    start: vi.fn(async (_input: { runId: string }) => undefined),
    stop: vi.fn(async (_runId: string) => undefined),
    finish: vi.fn(async (id: string, input: { state: string }) => {
        const run = (state.runs as { id: string; state: string }[]).find((row) => row.id === id);
        if (!run || !["queued", "running"].includes(run.state)) return false;
        run.state = input.state;
        return true;
    }),
    issue: vi.fn(async (_runId: string) => "fresh-token")
}));

/** The subset of Prisma's filters these queries use. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, want]) => {
        if (key === "OR")
            return (want as Record<string, unknown>[]).some((part) => matches(row, part));
        const have = row[key];
        if (want instanceof Date) return have instanceof Date && have.getTime() === want.getTime();
        if (want === null || typeof want !== "object") return have === want;
        const rule = want as {
            in?: unknown[];
            notIn?: unknown[];
            not?: unknown;
            lt?: Date;
            gte?: Date;
        };
        if (rule.in) return rule.in.includes(have);
        if (rule.notIn) return !rule.notIn.includes(have);
        if ("not" in rule) return have !== rule.not;
        if (rule.lt) return have instanceof Date && have < rule.lt;
        if (rule.gte) return have instanceof Date && have >= rule.gte;
        return matches(have as Record<string, unknown>, want as Record<string, unknown>);
    });
}

vi.mock("@polaris/db", () => {
    type Query = { where: Record<string, unknown>; take?: number; data?: Record<string, unknown> };
    const found = (where: Record<string, unknown>) =>
        (state.runs as Record<string, unknown>[]).filter((run) => matches(run, where));
    const agentRun = {
        count: async ({ where }: Query) => found(where).length,
        findMany: async ({ where, take }: Query) =>
            found(where)
                .sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime())
                .slice(0, take)
                .map((run) => ({ ...run })),
        updateMany: async ({ where, data }: Query) => {
            const rows = found(where);
            rows.forEach((run) => Object.assign(run, data));
            return { count: rows.length };
        }
    };
    const prisma = {
        agentRun,
        agentRepo: {
            update: async () => ({}),
            findMany: async ({
                where
            }: {
                where: { enabled: boolean; runs: { some: Record<string, unknown> } };
            }) => [
                ...new Map(
                    found(where.runs.some)
                        .map((run) => run.repo as Repo)
                        .filter((repo) => repo.enabled === where.enabled)
                        .map((repo) => [repo.ownerId, { ownerId: repo.ownerId }])
                ).values()
            ]
        },
        $executeRawUnsafe: async (sql: string) => state.locks.push(sql),
        $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma)
    };
    return { prisma };
});
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) =>
        state.paused.has(key.replace("agents.pause.", ""))
            ? JSON.stringify({ reason: "manual", since: "2026-01-02T03:04:05.000Z" })
            : null,
    setSetting: vi.fn()
}));
// The machine the suite runs on is not the one being modeled: room is always there.
vi.mock("@/lib/agents/run-admission", () => ({ machineHasRoom: () => true }));
vi.mock("@/lib/agents/agent-notices", () => ({ noticeRunFinished: vi.fn(async () => undefined) }));
vi.mock("@/lib/agents/agent-run-service", async (original) => ({
    ...(await original<typeof import("@/lib/agents/agent-run-service")>()),
    finishAgentRun: state.finish,
    issueRunToken: state.issue
}));
vi.mock("@/lib/agents/agent-server-executor", () => ({
    startServerRun: state.start,
    stopServerRun: state.stop,
    containerNameFor: (id: string) => `polaris-agent-${id}`,
    serverRunState: async (id: string) =>
        state.containers.has(id) ? state.containers.get(id) : "gone"
}));

import { sweepStaleRuns } from "@/lib/agents/agent-run-service";
import {
    cancelServerRun,
    LOST_CLAIM_MS,
    MAX_SERVER_RUNS,
    startWaitingServerRuns as claimSlots
} from "@/lib/agents/server-run-slots";

const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms);

function add(id: string, patch: Partial<Run> = {}, repo: Partial<Repo> = {}): Run {
    const run: Run = {
        id,
        repoId: "repo",
        prompt: `review ${id}`,
        trigger: "pr.opened",
        execution: "server",
        state: "queued",
        containerId: null,
        startedAt: null,
        createdAt: new Date(Date.UTC(2026, 0, 2) + state.runs.length),
        repo: { ownerId: "owner-1", enabled: true, repoFullName: "acme/widgets", ...repo },
        ...patch
    };
    state.runs.push(run);
    return run;
}

/** A pass, and every start it set off. */
async function startWaitingServerRuns() {
    const pass = await claimSlots();
    await Promise.all(pass.values());
    return pass;
}

const startedIds = () => state.start.mock.calls.map((call) => call[0].runId);

beforeEach(() => {
    state.runs.length = 0;
    state.locks.length = 0;
    state.paused.clear();
    state.containers.clear();
    state.start.mockClear();
    state.stop.mockClear();
    state.finish.mockClear();
});

describe("server run slots", () => {
    it("starts only as many as there is room for, oldest first", async () => {
        ["a", "b", "c", "d"].forEach((id) => add(id));
        expect((await startWaitingServerRuns()).size).toBe(MAX_SERVER_RUNS);
        expect(startedIds()).toEqual(["a", "b"]);
    });

    it("starts nothing while the box is full", async () => {
        add("x", { state: "running", startedAt: new Date(), containerId: "x" });
        add("y", { startedAt: new Date() });
        add("a");
        expect((await startWaitingServerRuns()).size).toBe(0);
        expect(state.start).not.toHaveBeenCalled();
    });

    it("never starts one run twice when two passes overlap", async () => {
        add("a");
        await Promise.all([startWaitingServerRuns(), startWaitingServerRuns()]);
        expect(state.start).toHaveBeenCalledTimes(1);
    });

    it("counts and claims under a database lock of its own", async () => {
        add("a");
        await startWaitingServerRuns();
        expect(state.locks).toEqual([expect.stringContaining("polaris.agents.server-run-slots")]);
    });

    it("closes a run that could not start and says why", async () => {
        add("a");
        state.start.mockRejectedValueOnce(new Error("no network left"));
        const pass = await startWaitingServerRuns();
        expect(await pass.get("a")).toBe("no network left");
        expect(state.stop).toHaveBeenCalledWith("a");
        expect(state.finish).toHaveBeenCalledWith("a", {
            state: "failed",
            error: "no network left"
        });
    });
});

describe("a start that is still going", () => {
    function holdStart(): () => void {
        let release = () => {};
        state.start.mockImplementationOnce(
            () => new Promise<undefined>((done) => (release = () => done(undefined)))
        );
        return () => release();
    }

    it("holds up neither the caller nor the next pass", async () => {
        const release = holdStart();
        add("slow");
        const first = await claimSlots();
        add("next");
        const second = await claimSlots();
        expect(await second.get("next")).toBeNull();
        expect(startedIds()).toEqual(["slow", "next"]);
        release();
        expect(await first.get("slow")).toBeNull();
    });

    it("takes its container down when the run was canceled meanwhile", async () => {
        const release = holdStart();
        const run = add("a");
        const pass = await claimSlots();
        await vi.waitFor(() => expect(state.start).toHaveBeenCalled());
        await cancelServerRun("a", "Canceled from Polaris.");
        state.stop.mockClear();
        release();
        expect(await pass.get("a")).toBeNull();
        expect(run.state).toBe("cancelled");
        expect(state.stop.mock.calls).toEqual([["a"]]);
    });

    it("never starts a run canceled before its container was asked for", async () => {
        const run = add("a");
        state.issue.mockImplementationOnce(async () => {
            run.state = "cancelled";
            return "fresh-token";
        });
        await startWaitingServerRuns();
        expect(state.start).not.toHaveBeenCalled();
    });

    it("keeps a canceled run canceled when its start then fails", async () => {
        const run = add("a");
        state.start.mockImplementationOnce(async () => {
            run.state = "cancelled";
            throw new Error("network removed");
        });
        const pass = await startWaitingServerRuns();
        expect(await pass.get("a")).toBeNull();
        expect(run.state).toBe("cancelled");
    });

    it("stops a container that came up between a cancel's stop and its close", async () => {
        add("a", { state: "running", startedAt: new Date() });
        await cancelServerRun("a", "Canceled from Polaris.");
        const [before, after] = state.stop.mock.invocationCallOrder;
        const closed = state.finish.mock.invocationCallOrder[0]!;
        expect(before).toBeLessThan(closed);
        expect(after).toBeGreaterThan(closed);
    });
});

describe("a run held back in the queue", () => {
    it("waits out its owner's pause without blocking other owners or manual runs", async () => {
        state.paused.add("owner-1");
        const held = add("held");
        add("manual", { trigger: "manual" });
        add("other", {}, { ownerId: "owner-2" });
        await startWaitingServerRuns();
        expect(startedIds()).toEqual(["manual", "other"]);
        expect(held).toMatchObject({ state: "queued", startedAt: null });
    });

    it("starts a run done again by hand during the pause", async () => {
        state.paused.add("owner-1");
        add("before");
        add("retried", { createdAt: new Date("2026-01-02T03:05:00.000Z") });
        await startWaitingServerRuns();
        expect(startedIds()).toEqual(["retried"]);
    });

    it("starts once the pause is lifted", async () => {
        state.paused.add("owner-1");
        add("held");
        await startWaitingServerRuns();
        state.paused.clear();
        await startWaitingServerRuns();
        expect(startedIds()).toEqual(["held"]);
    });

    it("does not start for a repository switched off since, even by hand", async () => {
        add("off", { trigger: "manual" }, { enabled: false });
        add("on");
        await startWaitingServerRuns();
        expect(startedIds()).toEqual(["on"]);
    });
});

describe("a start a restart interrupted", () => {
    const interrupted = () => ({ startedAt: ago(LOST_CLAIM_MS + 1000) });

    it("queues the run again when no container came up", async () => {
        add("a", interrupted());
        add("b", interrupted());
        await startWaitingServerRuns();
        expect(startedIds()).toEqual(["a", "b"]);
    });

    it("keeps the container that did come up, and its slot", async () => {
        const run = add("a", interrupted());
        state.containers.set("a", "running");
        await startWaitingServerRuns();
        expect(run).toMatchObject({ state: "running", containerId: "polaris-agent-a" });
        expect(state.start).not.toHaveBeenCalled();
    });

    it("leaves a recent claim, and one the engine will not answer for, alone", async () => {
        const recent = add("recent", { startedAt: ago(1000) });
        const unknown = add("unknown", interrupted());
        state.containers.set("unknown", null);
        await startWaitingServerRuns();
        expect(recent.startedAt).not.toBeNull();
        expect(unknown).toMatchObject({ state: "queued", containerId: null });
        expect(unknown.startedAt).not.toBeNull();
        expect(state.start).not.toHaveBeenCalled();
    });
});

describe("the stale sweep", () => {
    it("measures a server run from its start and stops the one it closes", async () => {
        const waiting = add("waiting", { createdAt: ago(20 * HOUR) });
        const late = add("late", {
            state: "running",
            createdAt: ago(20 * HOUR),
            startedAt: ago(HOUR)
        });
        const stale = add("stale", {
            state: "running",
            createdAt: ago(20 * HOUR),
            startedAt: ago(7 * HOUR)
        });
        const job = add("job", { execution: "actions", createdAt: ago(7 * HOUR) });
        expect(await sweepStaleRuns()).toBe(2);
        expect([waiting.state, late.state, stale.state, job.state]).toEqual([
            "queued",
            "running",
            "failed",
            "failed"
        ]);
        expect(state.stop.mock.calls).toEqual([["stale"]]);
    });
});
