/**
 * A run waits for a plan limit's named reset, starts once it passes, can be
 * forced once, and is never held by a reset that is past or missing. Runs that
 * cannot start never keep anybody else's waiting.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row extends Record<string, unknown> {
    id: string;
    state: string;
    startedAt: Date | null;
    heldUntil: Date | null;
    holdForced: boolean;
    createdAt: Date;
    repo: { ownerId: string; repoFullName: string; model: string; enabled: boolean };
}

const db = vi.hoisted(() => ({
    runs: [] as unknown[],
    cooled: null as null | number,
    paused: new Set<string>(),
    next: null as null | { model: string; attempt: number },
    report: vi.fn(async (_id: string) => undefined as void),
    redispatch: vi.fn(async (_id: string) => undefined),
    startServer: vi.fn(async () => new Map())
}));

vi.mock("@polaris/db", async () => {
    const { matches } = await import("./run-rows");
    type Where = Record<string, unknown>;
    const found = (where: Where) => (db.runs as Row[]).filter((run) => matches(run, where));
    const heldAt = (run: Row) => run.heldUntil?.getTime() ?? Infinity;
    const byHold = (a: Row, b: Row) =>
        heldAt(a) === heldAt(b)
            ? a.createdAt.getTime() - b.createdAt.getTime()
            : heldAt(a) - heldAt(b);
    const first = async ({ where }: { where: Where }) => {
        const row = found(where)[0];
        return row ? { ...row } : null;
    };
    return {
        prisma: {
            agentRun: {
                findMany: async ({ where, take }: { where: Where; take: number }) =>
                    found(where)
                        .sort(byHold)
                        .slice(0, take)
                        .map((run) => ({ ...run })),
                findUnique: first,
                findFirst: first,
                updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
                    const rows = found(where);
                    rows.forEach((run) => Object.assign(run, data));
                    return { count: rows.length };
                }
            },
            agentRepo: {
                findMany: async ({ where }: { where: { runs: { some: Where } } }) =>
                    [...new Set(found(where.runs.some).map((run) => run.repo.ownerId))].map(
                        (ownerId) => ({ ownerId })
                    )
            },
            userModelKey: {
                updateMany: async () => {
                    db.cooled = null;
                    return { count: 1 };
                }
            }
        }
    };
});

// The router, reading the plan account's cool-down as the row holds it.
vi.mock("@/lib/polar/models", () => ({
    resolvePolarModel: async () => ({
        routed: { steps: [{ provider: "chatgpt-plan:a", modelId: "m", keyId: "a" }] }
    })
}));
vi.mock("@/lib/polar/router/health", () => ({
    forgetKeyLimit: () => undefined,
    limitedUntil: (_: unknown, now: number) =>
        db.cooled !== null && db.cooled > now ? db.cooled : null
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) =>
        db.paused.has(key.replace("agents.pause.", ""))
            ? JSON.stringify({ reason: "manual", since: "2026-01-02T03:04:05.000Z" })
            : null,
    setSetting: vi.fn()
}));
vi.mock("@/lib/polar/chatgpt-plan/accounts", () => ({ isPlanProvider: () => true }));
vi.mock("@/lib/agents/account-rotation", () => ({
    limitOf: () => ({ kind: "other", resetAt: null })
}));
vi.mock("@/lib/agents/repo-model", () => ({ compatModelOf: () => "chatgpt-plan:a/m" }));
vi.mock("@/lib/agents/run-status-comment", () => ({ reportRunStatus: db.report }));
vi.mock("@/lib/agents/agent-server-executor", () => ({ stopServerRun: async () => undefined }));
vi.mock("@/lib/agents/server-run-slots", () => ({ startWaitingServerRuns: db.startServer }));
vi.mock("@/lib/agents/agent-dispatch", () => ({ redispatchRun: db.redispatch }));
vi.mock("@/lib/agents/agent-fallback", () => ({
    nextFallback: async () => ({ left: true, next: db.next })
}));

import { finishAgentRun } from "@/lib/agents/agent-run-service";
import {
    applyServerHolds,
    holdRefusedRun,
    limitResetOf,
    nextHold,
    releaseHeldWorkflowRuns,
    tryRunNow
} from "@/lib/agents/limit-hold";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const RESET = Date.parse("2026-12-23T20:49:42.000Z");
const REFUSAL = "ChatGPT plan limit reached, resets at 2026-12-23T20:49:42.000Z.";
const PAST = new Date(NOW - 60_000);

function add(extra: Partial<Row> = {}, repo: Partial<Row["repo"]> = {}): Row {
    const row: Row = {
        id: `run-${db.runs.length}`,
        state: "queued",
        execution: "server",
        trigger: "pr.opened",
        model: "compat/chatgpt-plan:a/m",
        error: null,
        startedAt: null,
        heldUntil: null,
        holdForced: false,
        limitHolds: 0,
        attempt: 1,
        createdAt: new Date(NOW - 86_400_000 + db.runs.length),
        repo: { ownerId: "u", repoFullName: "o/r", model: "x", enabled: true, ...repo },
        ...extra
    };
    db.runs.push(row);
    return row;
}

const workflow = (extra: Partial<Row> = {}, repo: Partial<Row["repo"]> = {}) =>
    add({ execution: "actions", ...extra }, repo);

beforeEach(() => {
    db.runs.length = 0;
    db.cooled = null;
    db.next = null;
    db.paused.clear();
    db.report.mockClear();
    db.redispatch.mockClear();
    db.startServer.mockClear();
});

describe("limitResetOf", () => {
    it("reads a future reset and ignores a past or missing one", () => {
        expect(limitResetOf(REFUSAL, NOW)).toBe(RESET);
        expect(limitResetOf(REFUSAL, RESET + 1)).toBeNull();
        expect(limitResetOf("ChatGPT plan limit reached.", NOW)).toBeNull();
    });
});

describe("holding", () => {
    it("holds a new run while the reset is ahead, and frees it at the reset", async () => {
        const run = add();
        db.cooled = RESET;
        await applyServerHolds(NOW);
        expect(run.heldUntil?.getTime()).toBe(RESET);
        await applyServerHolds(RESET);
        expect(run.heldUntil).toBeNull();
    });

    it("does not hold without a known reset", async () => {
        const run = add();
        await applyServerHolds(NOW);
        expect(run.heldUntil).toBeNull();
        expect(nextHold({ heldUntil: NOW - 1, holdForced: false }, null, null, NOW)).toBeNull();
    });

    it("puts a refused run back to waiting instead of failing it", async () => {
        const run = add({ state: "running" });
        expect(await holdRefusedRun(run.id, { error: REFUSAL }, NOW)).toBe(true);
        expect(run.state).toBe("queued");
        expect(run.heldUntil?.getTime()).toBe(RESET);
    });

    it("lets a refusal with no reset ahead fail as before", async () => {
        const run = add({ state: "running" });
        expect(await holdRefusedRun(run.id, { error: "The build failed." }, NOW)).toBe(false);
        expect(await holdRefusedRun(run.id, { error: REFUSAL }, RESET + 1)).toBe(false);
    });

    it("does not wait for the status comment", async () => {
        add();
        db.cooled = RESET;
        let written = () => {};
        db.report.mockImplementationOnce(() => new Promise<void>((done) => (written = done)));
        await applyServerHolds(NOW);
        await vi.waitFor(() => expect(db.report).toHaveBeenCalledTimes(1));
        written();
    });

    it("starts the next server run when a refused one frees its slot", async () => {
        const reset = new Date(Date.now() + 3_600_000).toISOString();
        const run = add({ state: "running", startedAt: new Date() });
        const error = `ChatGPT plan limit reached, resets at ${reset}.`;
        expect(await finishAgentRun(run.id, { state: "failed", error })).toBe(false);
        expect(run.state).toBe("queued");
        await vi.waitFor(() => expect(db.startServer).toHaveBeenCalled());
    });
});

describe("a refused workflow run with a fallback list", () => {
    const refused = { error: REFUSAL, failureKind: "rate-ceiling" };

    it("waits when no model left in it can be used", async () => {
        const run = workflow({ state: "running" });
        expect(await holdRefusedRun(run.id, refused, NOW)).toBe(true);
        expect(run.heldUntil?.getTime()).toBe(RESET);
    });

    it("moves on when one can", async () => {
        db.next = { model: "anthropic/model", attempt: 2 };
        const run = workflow({ state: "running" });
        expect(await holdRefusedRun(run.id, refused, NOW)).toBe(false);
        expect(run.state).toBe("running");
    });
});

describe("runs that cannot start", () => {
    it("do not keep another owner's workflow run from being released", async () => {
        db.paused.add("paused");
        for (let index = 0; index < 25; index += 1) {
            workflow({ heldUntil: new Date(NOW - 120_000) }, { ownerId: "paused" });
            workflow({ heldUntil: new Date(NOW - 120_000) }, { enabled: false });
        }
        const other = workflow({ heldUntil: PAST }, { ownerId: "other" });
        expect(await releaseHeldWorkflowRuns(NOW)).toBe(1);
        expect(db.redispatch.mock.calls).toEqual([[other.id]]);
        expect(other).toMatchObject({ heldUntil: null, startedAt: new Date(NOW) });
    });

    it("do not keep another owner's server hold from being lifted", async () => {
        db.paused.add("paused");
        for (let index = 0; index < 120; index += 1)
            add({ heldUntil: PAST }, { ownerId: "paused" });
        for (let index = 0; index < 120; index += 1) add();
        const other = add({ heldUntil: PAST }, { ownerId: "other" });
        await applyServerHolds(NOW);
        expect(other.heldUntil).toBeNull();
    });

    it("stay held until the reset is reached", async () => {
        db.cooled = RESET;
        const run = workflow({ heldUntil: new Date(RESET) });
        expect(await releaseHeldWorkflowRuns(NOW)).toBe(0);
        expect(run.heldUntil?.getTime()).toBe(RESET);
        expect(await releaseHeldWorkflowRuns(RESET)).toBe(1);
    });
});

describe("Try now", () => {
    it("ignores the hold, and lifts the plan's cool-down", async () => {
        db.cooled = Date.now() + 3_600_000;
        const run = add({ heldUntil: new Date(db.cooled) });
        expect(await tryRunNow(run.id)).toBe("started");
        expect(run).toMatchObject({ heldUntil: null, holdForced: true });
        expect(db.cooled).toBeNull();
        expect(db.startServer).toHaveBeenCalled();
    });

    it("dispatches a workflow run even while automatic runs are paused", async () => {
        db.paused.add("u");
        const run = workflow({ heldUntil: new Date(RESET) });
        expect(await tryRunNow(run.id)).toBe("started");
        expect(db.redispatch.mock.calls).toEqual([[run.id]]);
        expect(run.heldUntil).toBeNull();
        expect(run.startedAt).not.toBeNull();
    });

    it("says why nothing started, and leaves the run as it was", async () => {
        const off = workflow({ heldUntil: new Date(RESET) }, { enabled: false });
        expect(await tryRunNow(off.id)).toBe("disabled");
        expect(off.heldUntil?.getTime()).toBe(RESET);
        expect(await tryRunNow(workflow({ state: "running" }).id)).toBe("gone");
        expect(db.redispatch).not.toHaveBeenCalled();
    });
});

describe("a run that already posted its review", () => {
    it("is not held to post it again", async () => {
        const run = add({ state: "running" });
        Object.assign(run, {
            report: JSON.stringify({ review: { reviewId: 1, hasFindings: false } })
        });
        expect(await holdRefusedRun(run.id, { error: REFUSAL }, NOW)).toBe(false);
        expect(run.state).toBe("running");
    });
});
