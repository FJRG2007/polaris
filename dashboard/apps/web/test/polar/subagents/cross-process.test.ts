// @vitest-environment node
/**
 * Two dashboard processes share one database. Each holds its own subagents in
 * memory (abort handles, steers), so the ceilings and "Stop all" have to be
 * read and written on the rows. Here two module graphs stand in for the two
 * processes and a small in-memory table for the database they share.
 */

import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

const db = vi.hoisted(() => {
    const rows: Row[] = [];
    const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value) as number | string;
    const matches = (row: Row, where: Where | undefined): boolean => {
        for (const [key, condition] of Object.entries(where ?? {})) {
            if (key === "AND") {
                if (!(condition as Where[]).every((part) => matches(row, part))) return false;
                continue;
            }
            if (key === "OR") {
                if (!(condition as Where[]).some((part) => matches(row, part))) return false;
                continue;
            }
            const value = row[key] ?? null;
            if (condition === null) {
                if (value !== null) return false;
                continue;
            }
            if (condition instanceof Date || typeof condition !== "object") {
                if (comparable(value) !== comparable(condition)) return false;
                continue;
            }
            const test = condition as { lt?: unknown; lte?: unknown; gte?: unknown; in?: unknown[]; not?: unknown };
            if ("in" in test && !test.in!.includes(value)) return false;
            if ("not" in test && (test.not === null ? value === null : comparable(value) === comparable(test.not)))
                return false;
            const ordered = ["lt", "lte", "gte"].filter((op) => op in test);
            if (ordered.length > 0 && value === null) return false;
            if ("lt" in test && !(comparable(value) < comparable(test.lt))) return false;
            if ("lte" in test && !(comparable(value) <= comparable(test.lte))) return false;
            if ("gte" in test && !(comparable(value) >= comparable(test.gte))) return false;
        }
        return true;
    };
    const pick = (row: Row, select?: Record<string, boolean>) =>
        select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key] ?? null])) : { ...row };
    const table = {
        create: async ({ data }: { data: Row }) => {
            rows.push({ status: "running", endedAt: null, stopRequestedAt: null, delivered: false, ...data });
        },
        count: async ({ where }: { where: Where }) => rows.filter((row) => matches(row, where)).length,
        deleteMany: async ({ where }: { where: Where }) => {
            const gone = rows.filter((row) => matches(row, where));
            for (const row of gone) rows.splice(rows.indexOf(row), 1);
            return { count: gone.length };
        },
        updateMany: async ({ where, data }: { where: Where; data: Row }) => {
            const hit = rows.filter((row) => matches(row, where));
            for (const row of hit) Object.assign(row, data);
            return { count: hit.length };
        },
        update: async ({ where, data }: { where: Where; data: Row }) => {
            const row = rows.find((entry) => matches(entry, where));
            if (!row) throw new Error("not found");
            Object.assign(row, data);
            return row;
        },
        findMany: async ({ where, select }: { where: Where; select?: Record<string, boolean> }) =>
            rows.filter((row) => matches(row, where)).map((row) => pick(row, select)),
        findFirst: async ({ where, select }: { where: Where; select?: Record<string, boolean> }) => {
            const row = rows.find((entry) => matches(entry, where));
            return row ? pick(row, select) : null;
        }
    };
    return { rows, prisma: { polarSubagentRun: table } };
});

const caller = vi.hoisted(() => ({ id: "u1" as string | null }));

vi.mock("@polaris/db", () => ({ prisma: db.prisma, Prisma: {} }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/polar/credit", () => ({ polarOutputTokens: () => 1000 }));
vi.mock("@/lib/polar/access", async () => {
    const { NextResponse } = await import("next/server");
    return { polarCaller: async () => (caller.id ? { id: caller.id, viewingAs: null } : NextResponse.json({}, { status: 401 })) };
});

const THREAD = "22222222-2222-4222-8222-222222222222";
const OTHER_THREAD = "33333333-3333-4333-8333-333333333333";
const USAGE = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 }
};

/** A model that works until it is stopped. */
function busyModel() {
    return new MockLanguageModelV4({
        doGenerate: (options) =>
            new Promise((_resolve, reject) => {
                const signal = options.abortSignal;
                if (signal?.aborted) return reject(signal.reason);
                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            })
    });
}

/** A model that answers at once. */
function quickModel() {
    return new MockLanguageModelV4({
        doGenerate: async () => ({
            content: [{ type: "text" as const, text: "done" }],
            finishReason: { unified: "stop" as const, raw: "stop" },
            usage: USAGE,
            warnings: []
        })
    });
}

const holder = globalThis as typeof globalThis & {
    __polarSubagents?: unknown;
    __polarSubagentHeartbeat?: ReturnType<typeof setInterval> | null;
};

/** One dashboard process: its own registry, runner and routes. */
async function dashboardProcess() {
    vi.resetModules();
    delete holder.__polarSubagents;
    if (holder.__polarSubagentHeartbeat) clearInterval(holder.__polarSubagentHeartbeat);
    holder.__polarSubagentHeartbeat = null;
    const registry = await import("@/lib/polar/subagents/registry");
    const runner = await import("@/lib/polar/subagents/runner");
    const store = await import("@/lib/polar/subagents/store");
    const types = await import("@/lib/polar/subagents/types");
    const sizing = await import("@/lib/polar/subagents/sizing");
    const threadRoute = await import("@/app/api/polar/threads/[id]/subagents/route");
    const runRoute = await import("@/app/api/polar/subagents/[id]/route");
    return { registry, runner, store, types, sizing, threadRoute, runRoute };
}

type Process = Awaited<ReturnType<typeof dashboardProcess>>;

function hostOf(
    process: Process,
    model: MockLanguageModelV4,
    overrides: Partial<Parameters<Process["runner"]["runSubagent"]>[0]> = {}
): Parameters<Process["runner"]["runSubagent"]>[0] {
    return {
        userId: "u1",
        threadId: THREAD,
        tools: {},
        approval: {},
        webNames: new Set(),
        active: () => [],
        resolve: async () =>
            ({
                model,
                option: { provider: "p", providerName: "P", model: "m", name: "M" },
                credential: { source: "own" }
            }) as never,
        signal: new AbortController().signal,
        depth: 0,
        types: process.types.subagentTypes([]),
        spent: async () => undefined,
        started: { count: 0 },
        ...overrides
    };
}

const task = { description: "Look", prompt: "Find it.", type: "general", background: true };

/** Waits until the shared table holds `count` live rows. */
async function untilRunning(count: number): Promise<void> {
    for (let tries = 0; tries < 200; tries += 1) {
        if (db.rows.filter((row) => row.status === "running").length >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`never reached ${count} running rows`);
}

let a: Process;
let b: Process;

beforeEach(async () => {
    db.rows.length = 0;
    caller.id = "u1";
    a = await dashboardProcess();
    b = await dashboardProcess();
});

afterEach(() => {
    a.registry.resetSubagents();
    b.registry.resetSubagents();
    if (holder.__polarSubagentHeartbeat) clearInterval(holder.__polarSubagentHeartbeat);
    holder.__polarSubagentHeartbeat = null;
});

describe("subagent ceilings across two processes", () => {
    it("holds the person's running ceiling though neither process alone reaches it", async () => {
        const limit = { maxAgents: 2 };
        const first = a.runner.runSubagent(hostOf(a, busyModel(), limit), { input: task, toolCallId: null });
        await untilRunning(1);
        const second = b.runner.runSubagent(hostOf(b, busyModel(), limit), { input: task, toolCallId: null });
        await untilRunning(2);
        // One here, one there: this process alone would let a third in.
        expect(a.registry.runningCount("u1")).toBe(1);
        expect(await a.runner.runSubagent(hostOf(a, busyModel(), limit), { input: task, toolCallId: null })).toBe(
            "too_many"
        );
        // The refused run took its row back and holds no place.
        expect(db.rows).toHaveLength(2);
        expect(a.registry.runningCount("u1")).toBe(1);
        // Another person is not counted against it.
        const other = a.runner.runSubagent(hostOf(a, quickModel(), { ...limit, userId: "u2" }), {
            input: task,
            toolCallId: null
        });
        expect(await other).toMatchObject({ status: "done" });

        a.registry.stopThreadSubagents("u1", THREAD);
        b.registry.stopThreadSubagents("u1", THREAD);
        expect(await first).toMatchObject({ status: "stopped" });
        expect(await second).toMatchObject({ status: "stopped" });
    });

    it("holds the prompt's ceiling across the starts both processes made since it was sent", async () => {
        const budget = a.sizing.effectiveBudget({ prompt: "use at most 2 agents", setting: null });
        expect(budget.cap).toBe(2);
        const since = new Date(Date.now() - 1000);
        // Each process has its own started counter, as two requests would.
        const one = await a.runner.runSubagent(hostOf(a, quickModel(), { budget, budgetSince: since }), {
            input: task,
            toolCallId: null
        });
        const two = await b.runner.runSubagent(hostOf(b, quickModel(), { budget, budgetSince: since }), {
            input: task,
            toolCallId: null
        });
        expect(one).toMatchObject({ status: "done" });
        expect(two).toMatchObject({ status: "done" });
        expect(
            await b.runner.runSubagent(hostOf(b, quickModel(), { budget, budgetSince: since }), {
                input: task,
                toolCallId: null
            })
        ).toBe("size_cap");
        // Runs from before the prompt, or in another chat, do not count.
        expect(
            await b.runner.runSubagent(hostOf(b, quickModel(), { budget, budgetSince: new Date(Date.now() + 1) }), {
                input: task,
                toolCallId: null
            })
        ).toMatchObject({ status: "done" });
        expect(
            await a.runner.runSubagent(
                hostOf(a, quickModel(), { budget, budgetSince: since, threadId: OTHER_THREAD }),
                { input: task, toolCallId: null }
            )
        ).toMatchObject({ status: "done" });
    });

    it("lets a run start when the rows cannot be counted, held by this process's own ceiling", async () => {
        const count = vi.spyOn(db.prisma.polarSubagentRun, "count").mockRejectedValueOnce(new Error("db down"));
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(
            await a.runner.runSubagent(hostOf(a, quickModel()), { input: task, toolCallId: null })
        ).toMatchObject({ status: "done" });
        count.mockRestore();
        error.mockRestore();
    });
});

describe("Stop all across two processes", () => {
    it("stops the runs the other process holds, on its next check, and nobody else's", async () => {
        const here = a.runner.runSubagent(hostOf(a, busyModel()), { input: task, toolCallId: null });
        await untilRunning(1);
        const there = b.runner.runSubagent(hostOf(b, busyModel()), { input: task, toolCallId: null });
        await untilRunning(2);
        const elsewhere = b.runner.runSubagent(hostOf(b, busyModel(), { threadId: OTHER_THREAD }), {
            input: task,
            toolCallId: null
        });
        await untilRunning(3);
        const theirs = b.runner.runSubagent(hostOf(b, busyModel(), { userId: "u2" }), {
            input: task,
            toolCallId: null
        });
        await untilRunning(4);

        // The person presses Stop all; the request lands on process A.
        const response = await a.threadRoute.POST(
            new Request(`http://polaris.test/api/polar/threads/${THREAD}/subagents`, {
                method: "POST",
                body: JSON.stringify({ action: "stop" })
            }),
            { params: Promise.resolve({ id: THREAD }) }
        );
        expect(await response.json()).toEqual({ stopped: 2 });
        expect(await here).toMatchObject({ status: "stopped" });

        // Process B reads the request on its next look at the runs it holds.
        await b.runner.checkHeldRuns(false);
        expect(await there).toMatchObject({ status: "stopped" });
        const settled = (id: string | undefined) => db.rows.find((row) => row.id === id)?.status;
        expect(b.registry.isRunning((await there as { id: string }).id)).toBe(false);

        // Another chat's run and another person's are still going.
        expect(db.rows.filter((row) => row.status === "running")).toHaveLength(2);
        expect(b.registry.runningCount("u1")).toBe(1);
        expect(b.registry.runningCount("u2")).toBe(1);
        b.registry.stopThreadSubagents("u1", OTHER_THREAD);
        b.registry.stopThreadSubagents("u2", THREAD);
        const ends = await Promise.all([elsewhere, theirs]);
        expect(ends.map((end) => settled((end as { id: string }).id))).toEqual(["stopped", "stopped"]);
    });

    it("stops one run another process holds, and answers not running for one nobody holds", async () => {
        const there = b.runner.runSubagent(hostOf(b, busyModel()), { input: task, toolCallId: null });
        await untilRunning(1);
        const id = db.rows[0]!.id as string;
        const post = (target: string) =>
            a.runRoute.POST(
                new Request(`http://polaris.test/api/polar/subagents/${target}`, {
                    method: "POST",
                    body: JSON.stringify({ action: "stop" })
                }),
                { params: Promise.resolve({ id: target }) }
            );
        expect((await post(id)).status).toBe(200);
        await b.runner.checkHeldRuns(false);
        expect(await there).toMatchObject({ status: "stopped" });
        // Ended now: nothing to stop, so the screen offers a resume.
        expect((await post(id)).status).toBe(409);
        // Another person cannot stop it through the row either.
        const again = b.runner.runSubagent(hostOf(b, busyModel()), { input: task, toolCallId: null });
        await untilRunning(1);
        const live = db.rows.find((row) => row.status === "running")!.id as string;
        caller.id = "u2";
        expect((await post(live)).status).toBe(409);
        await b.runner.checkHeldRuns(false);
        expect(b.registry.isRunning(live)).toBe(true);
        b.registry.stopThreadSubagents("u1", THREAD);
        await again;
    });

    it("touches the rows it holds only when asked to, so other processes count them live", async () => {
        const run = a.runner.runSubagent(hostOf(a, busyModel()), { input: task, toolCallId: null });
        await untilRunning(1);
        const row = db.rows[0]!;
        const before = new Date(0);
        row.heartbeatAt = before;
        await a.runner.checkHeldRuns(false);
        expect(row.heartbeatAt).toBe(before);
        await a.runner.checkHeldRuns(true);
        expect((row.heartbeatAt as Date).getTime()).toBeGreaterThan(0);
        a.registry.stopThreadSubagents("u1", THREAD);
        await run;
    });
});
