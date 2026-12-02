/**
 * A person's scheduled tasks: when one fires (once at a wall-clock moment in
 * its zone, across daylight saving changes, or on a cron schedule), that any
 * number of processes ticking at once fire a due task once, that a run-once
 * task ends after it fired, that a task into an existing session queues its
 * message rather than starting a session, that "Run now" fires once for a
 * double press, and that every save checks ownership.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Task {
    id: string;
    repoId: string | null;
    createdById: string;
    name: string;
    cli: string;
    schedule: string;
    timezone: string;
    runOnceAt: Date | null;
    prompt: string;
    enabled: boolean;
    notify: boolean;
    endedReason: string | null;
    targetSessionId: string | null;
    nextRunAt: Date | null;
    lastRunAt: Date | null;
    lastSessionId: string | null;
    lastError: string | null;
    createdAt: Date;
}

const store = vi.hoisted(() => ({
    tasks: [] as Task[],
    runs: [] as { scheduleId: string; status: string; trigger: string; sessionId: string | null; createdAt: Date }[],
    repos: [] as { id: string; ownerId: string }[],
    sessions: [] as { id: string; startedById: string; cli: string; repoId: string | null; title: string }[]
}));
const mocks = vi.hoisted(() => ({ admitSession: vi.fn(), deliverFirstPrompt: vi.fn(), deliverIntoSession: vi.fn() }));

function same(a: Date | null | undefined, b: Date | null | undefined) {
    return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/** Enough of Prisma's where for these queries. */
function matches(task: Task, where: Record<string, unknown>): boolean {
    for (const [key, value] of Object.entries(where)) {
        if (key === "OR") {
            if (!(value as Record<string, unknown>[]).some((part) => matches(task, part))) return false;
            continue;
        }
        const field = (task as unknown as Record<string, unknown>)[key];
        if (value && typeof value === "object" && !(value instanceof Date)) {
            const op = value as { lt?: Date; lte?: Date };
            if (op.lt && !(field instanceof Date && field < op.lt)) return false;
            if (op.lte && !(field instanceof Date && field <= op.lte)) return false;
            continue;
        }
        if (value === null ? field !== null : value instanceof Date ? !same(field as Date, value) : field !== value) return false;
    }
    return true;
}

const view = (task: Task) => ({ ...task, repo: task.repoId ? { repoFullName: "acme/app" } : null, runs: [] });

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSessionSchedule: {
            findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
                store.tasks
                    .filter((task) => {
                        const { OR: _reach, nextRunAt, ...rest } = where as { OR?: unknown; nextRunAt?: { lte: Date } };
                        return matches(task, rest) && (!nextRunAt || (task.nextRunAt !== null && task.nextRunAt <= nextRunAt.lte));
                    })
                    .map(view)
            ),
            findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
                const task = store.tasks.find((entry) => matches(entry, where));
                return task ? view(task) : null;
            }),
            updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Partial<Task> }) => {
                const hits = store.tasks.filter((task) => matches(task, where));
                for (const task of hits) Object.assign(task, data);
                return { count: hits.length };
            }),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Task> }) => {
                const task = store.tasks.find((entry) => entry.id === where.id)!;
                Object.assign(task, data);
                return task;
            }),
            count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => store.tasks.filter((task) => matches(task, where)).length),
            create: vi.fn(async ({ data }: { data: Partial<Task> }) => {
                const task = { id: `t-${store.tasks.length + 1}`, lastRunAt: null, lastSessionId: null, lastError: null, createdAt: new Date(), ...data } as Task;
                store.tasks.push(task);
                return view(task);
            }),
            deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
                const before = store.tasks.length;
                store.tasks = store.tasks.filter((task) => !matches(task, where));
                return { count: before - store.tasks.length };
            })
        },
        agentSessionScheduleRun: {
            create: vi.fn(async ({ data }: { data: (typeof store.runs)[number] }) => {
                store.runs.push(data);
            }),
            findMany: vi.fn(async () => []),
            deleteMany: vi.fn()
        },
        agentRepo: {
            findFirst: vi.fn(async ({ where }: { where: { id: string; ownerId: string } }) =>
                store.repos.find((repo) => repo.id === where.id && repo.ownerId === where.ownerId) ?? null
            )
        },
        agentSession: {
            findUnique: vi.fn(async () => null),
            findFirst: vi.fn(async ({ where }: { where: { id: string; startedById: string } }) =>
                store.sessions.find((session) => session.id === where.id && session.startedById === where.startedById) ?? null
            ),
            findMany: vi.fn(async ({ where }: { where: { id: { in: string[] }; startedById: string } }) =>
                store.sessions.filter((session) => where.id.in.includes(session.id) && session.startedById === where.startedById)
            )
        }
    }
}));
vi.mock("@/lib/agents/session-queue", () => ({ admitSession: mocks.admitSession }));
vi.mock("@/lib/agents/session-runtime", () => ({ deliverFirstPrompt: mocks.deliverFirstPrompt }));
vi.mock("@/lib/agents/session-deliver", () => ({ deliverIntoSession: mocks.deliverIntoSession }));
vi.mock("@/lib/agents/session-schedule-notices", () => ({ noticeScheduleProblem: vi.fn() }));
vi.mock("@/lib/agents/session-service", () => {
    class SessionRefusal extends Error {}
    return { SessionRefusal, readableFailure: () => "failed" };
});

const schedules = await import("@/lib/agents/session-schedules");

function task(overrides: Partial<Task> = {}): Task {
    const row: Task = {
        id: `t-${store.tasks.length + 1}`,
        repoId: "repo-1",
        createdById: "owner",
        name: "",
        cli: "claude",
        schedule: "0 9 * * *",
        timezone: "UTC",
        runOnceAt: null,
        prompt: "Do the thing",
        enabled: true,
        notify: true,
        endedReason: null,
        targetSessionId: null,
        nextRunAt: null,
        lastRunAt: null,
        lastSessionId: null,
        lastError: null,
        createdAt: new Date(),
        ...overrides
    };
    store.tasks.push(row);
    return row;
}

beforeEach(() => {
    store.tasks = [];
    store.runs = [];
    store.repos = [{ id: "repo-1", ownerId: "owner" }, { id: "repo-2", ownerId: "stranger" }];
    store.sessions = [
        { id: "s-mine", startedById: "owner", cli: "codex", repoId: null, title: "Mine" },
        { id: "s-theirs", startedById: "stranger", cli: "claude", repoId: "repo-2", title: "Theirs" }
    ];
    mocks.admitSession.mockReset().mockImplementation(async () => ({ session: { id: "new-session" }, queuedAt: null }));
    mocks.deliverFirstPrompt.mockReset().mockResolvedValue(undefined);
    mocks.deliverIntoSession.mockReset().mockResolvedValue({ outcome: "queued" });
});

describe("when a task fires", () => {
    it("reads a run-once moment on its own zone's clock", () => {
        expect(schedules.runOnceInstant("2026-12-01T09:00", "Europe/Madrid")?.toISOString()).toBe("2026-12-01T08:00:00.000Z");
        expect(schedules.runOnceInstant("2026-07-01T09:00", "Europe/Madrid")?.toISOString()).toBe("2026-07-01T07:00:00.000Z");
        expect(schedules.runOnceInstant("2026-12-01T09:00", "America/Los_Angeles")?.toISOString()).toBe("2026-12-01T17:00:00.000Z");
        expect(schedules.runOnceInstant("2026-13-01T09:00", "UTC")).toBeNull();
        expect(schedules.runOnceInstant("tomorrow", "UTC")).toBeNull();
    });

    it("lands on the right side of daylight saving changes", () => {
        // New York falls back at 02:00 on 2026-11-01: 01:30 happens twice; the
        // first (EDT) is the one meant.
        expect(schedules.runOnceInstant("2026-11-01T01:30", "America/New_York")?.toISOString()).toBe("2026-11-01T05:30:00.000Z");
        // The day after the change it is EST.
        expect(schedules.runOnceInstant("2026-11-02T01:30", "America/New_York")?.toISOString()).toBe("2026-11-02T06:30:00.000Z");
        // 02:30 on 2026-03-08 does not exist there; it still names one moment,
        // within the hour the clocks skipped.
        const gap = schedules.runOnceInstant("2026-03-08T02:30", "America/New_York")!;
        expect(gap.getTime()).toBeGreaterThanOrEqual(Date.parse("2026-03-08T06:30:00Z"));
        expect(gap.getTime()).toBeLessThanOrEqual(Date.parse("2026-03-08T07:30:00Z"));
    });

    it("is never once ended or off, its moment once for run-once, its next cron minute otherwise", () => {
        const at = new Date("2026-12-01T08:00:00Z");
        const after = new Date("2026-11-30T12:00:00Z");
        expect(schedules.nextFiringOf({ schedule: "", timezone: "UTC", enabled: true, runOnceAt: at, endedReason: null }, after)).toEqual(at);
        expect(schedules.nextFiringOf({ schedule: "", timezone: "UTC", enabled: true, runOnceAt: at, endedReason: "fired" }, after)).toBeNull();
        expect(schedules.nextFiringOf({ schedule: "0 9 * * *", timezone: "UTC", enabled: false, runOnceAt: null, endedReason: null }, after)).toBeNull();
        expect(
            schedules.nextFiringOf({ schedule: "0 9 * * *", timezone: "Europe/Madrid", enabled: true, runOnceAt: null, endedReason: null }, after)?.toISOString()
        ).toBe("2026-12-01T08:00:00.000Z");
    });
});

describe("the scheduler's minute", () => {
    const NOW = new Date("2026-12-01T08:00:30Z");

    it("fires a due task once however many processes tick at the same time", async () => {
        task({ nextRunAt: new Date("2026-12-01T08:00:00Z") });
        const results = await Promise.all(Array.from({ length: 5 }, () => schedules.tickSessionSchedules(NOW)));
        expect(results.reduce((sum, result) => sum + result.started, 0)).toBe(1);
        expect(mocks.admitSession).toHaveBeenCalledTimes(1);
        expect(store.runs).toHaveLength(1);
    });

    it("ends a run-once task after it fired, and never fires it again", async () => {
        const moment = new Date("2026-12-01T08:00:00Z");
        const row = task({ schedule: "", runOnceAt: moment, nextRunAt: moment });
        await schedules.tickSessionSchedules(NOW);
        expect(row).toMatchObject({ enabled: false, nextRunAt: null, endedReason: "fired" });
        await schedules.tickSessionSchedules(new Date("2026-12-02T08:00:30Z"));
        expect(mocks.admitSession).toHaveBeenCalledTimes(1);
    });

    it("sends a task aimed at a session into it instead of starting one, as its owner", async () => {
        task({ targetSessionId: "s-mine", repoId: null, name: "Nightly", nextRunAt: new Date("2026-12-01T08:00:00Z") });
        await schedules.tickSessionSchedules(NOW);
        expect(mocks.admitSession).not.toHaveBeenCalled();
        expect(mocks.deliverIntoSession).toHaveBeenCalledTimes(1);
        const [sessionId, ownerId, text] = mocks.deliverIntoSession.mock.calls[0]!;
        expect([sessionId, ownerId]).toEqual(["s-mine", "owner"]);
        expect(text).toContain('[Scheduled task "Nightly"]');
        expect(text).toContain("Do the thing");
        expect(store.runs[0]).toMatchObject({ status: "queued", sessionId: "s-mine", trigger: "schedule" });
    });

    it("records a delivery straight into an idle session as delivered", async () => {
        mocks.deliverIntoSession.mockResolvedValue({ outcome: "sent" });
        task({ targetSessionId: "s-mine", nextRunAt: new Date("2026-12-01T08:00:00Z") });
        await schedules.tickSessionSchedules(NOW);
        expect(store.runs[0]?.status).toBe("delivered");
    });

    it("switches a task off for good when the session it sends to is gone", async () => {
        mocks.deliverIntoSession.mockResolvedValue({ refusal: "gone" });
        const row = task({ targetSessionId: "s-mine", nextRunAt: new Date("2026-12-01T08:00:00Z") });
        await schedules.tickSessionSchedules(NOW);
        expect(row).toMatchObject({ enabled: false, endedReason: "target_gone" });
        expect(store.runs[0]?.status).toBe("failed");
    });

    it("switches off a schedule that no longer parses, saying why", async () => {
        const row = task({ schedule: "not a cron", nextRunAt: new Date("2026-12-01T08:00:00Z") });
        await schedules.tickSessionSchedules(NOW);
        expect(row).toMatchObject({ enabled: false, endedReason: "invalid" });
        expect(mocks.admitSession).not.toHaveBeenCalled();
    });

    it("starts a workspace session for a task with no repository", async () => {
        task({ repoId: null, nextRunAt: new Date("2026-12-01T08:00:00Z"), name: "Inbox sweep" });
        await schedules.tickSessionSchedules(NOW);
        expect(mocks.admitSession.mock.calls[0]![0]).toMatchObject({ repoId: null, startedById: "owner", title: "Inbox sweep" });
    });
});

describe("Run now", () => {
    it("fires once for a double press, and keeps the schedule", async () => {
        const next = new Date("2026-12-02T09:00:00Z");
        const row = task({ nextRunAt: next });
        const now = new Date("2026-12-01T10:00:00Z");
        const [first, second] = await Promise.all([
            schedules.firePersonalScheduleNow("owner", row.id, now),
            schedules.firePersonalScheduleNow("owner", row.id, now)
        ]);
        expect([first, second].filter((answer) => "status" in answer)).toHaveLength(1);
        expect([first, second].filter((answer) => "refusal" in answer && answer.refusal === "busy")).toHaveLength(1);
        expect(mocks.admitSession).toHaveBeenCalledTimes(1);
        expect(store.runs[0]?.trigger).toBe("manual");
        expect(row.nextRunAt).toEqual(next);
        // Past the gap it can run by hand again.
        const later = new Date(now.getTime() + schedules.FIRE_NOW_GAP_MS + 1);
        expect(await schedules.firePersonalScheduleNow("owner", row.id, later)).toEqual({ status: "started" });
    });

    it("is not somebody else's to press", async () => {
        const row = task();
        expect(await schedules.firePersonalScheduleNow("stranger", row.id)).toEqual({ refusal: "notFound" });
        expect(mocks.admitSession).not.toHaveBeenCalled();
    });
});

describe("saving a task", () => {
    const NOW = new Date("2026-11-30T12:00:00Z");
    const base = {
        name: "",
        kind: "once" as const,
        schedule: "",
        runAt: "2026-12-01T09:00",
        timezone: "Europe/Madrid",
        target: "new" as const,
        repoId: "repo-1",
        cli: "claude" as const,
        sessionId: null,
        prompt: "Triage",
        enabled: true,
        notify: true
    };

    it("stores a run-once task due at its moment", async () => {
        const saved = await schedules.savePersonalSchedule(base, "owner", NOW);
        expect("view" in saved && saved.view).toMatchObject({ kind: "once", runOnceAt: "2026-12-01T08:00:00.000Z", nextRunAt: "2026-12-01T08:00:00.000Z" });
    });

    it("refuses a moment that has passed", async () => {
        expect(await schedules.savePersonalSchedule({ ...base, runAt: "2026-11-30T12:59" }, "owner", new Date("2026-11-30T12:00:00Z"))).toEqual({
            refusal: "past"
        });
    });

    it("refuses a repository or a session the person does not own", async () => {
        expect(await schedules.savePersonalSchedule({ ...base, repoId: "repo-2" }, "owner", NOW)).toEqual({ refusal: "repo" });
        expect(
            await schedules.savePersonalSchedule({ ...base, target: "session", sessionId: "s-theirs", repoId: null }, "owner", NOW)
        ).toEqual({ refusal: "session" });
    });

    it("takes the agent of the session it sends to", async () => {
        const saved = await schedules.savePersonalSchedule(
            { ...base, kind: "recurring", schedule: "0 9 * * 1-5", target: "session", sessionId: "s-mine", repoId: null },
            "owner",
            NOW
        );
        expect("view" in saved && saved.view).toMatchObject({ target: "session", sessionId: "s-mine", cli: "codex", sessionTitle: "Mine" });
    });

    it("changes only the person's own task", async () => {
        const row = task({ createdById: "stranger" });
        expect(await schedules.savePersonalSchedule({ ...base, id: row.id }, "owner", NOW)).toEqual({ refusal: "notFound" });
        expect(row.prompt).toBe("Do the thing");
    });

    it("holds the per-person ceiling", async () => {
        for (let at = 0; at < 50; at++) task({ createdById: "owner" });
        expect(await schedules.savePersonalSchedule(base, "owner", NOW)).toEqual({ refusal: "tooMany" });
    });

    it("will not switch a fired run-once task back on", async () => {
        const row = task({ runOnceAt: new Date("2026-11-01T08:00:00Z"), enabled: false, endedReason: "fired" });
        expect(await schedules.setPersonalScheduleEnabled("owner", row.id, true, NOW)).toEqual({ refusal: "past" });
        expect(await schedules.setPersonalScheduleEnabled("stranger", row.id, false, NOW)).toEqual({ refusal: "notFound" });
    });
});

describe("the input", () => {
    it("asks for what each kind and target needs", async () => {
        const { personalScheduleInputSchema } = await import("@/lib/agents/session-schedule-input");
        const ok = {
            kind: "recurring",
            schedule: "0 9 * * *",
            timezone: "UTC",
            target: "new",
            cli: "claude",
            prompt: "x"
        };
        expect(personalScheduleInputSchema.safeParse(ok).success).toBe(true);
        expect(personalScheduleInputSchema.safeParse({ ...ok, schedule: "bad" }).success).toBe(false);
        expect(personalScheduleInputSchema.safeParse({ ...ok, kind: "once", runAt: "" }).success).toBe(false);
        expect(personalScheduleInputSchema.safeParse({ ...ok, target: "session", sessionId: null }).success).toBe(false);
        expect(personalScheduleInputSchema.safeParse({ ...ok, timezone: "Mars/Olympus" }).success).toBe(false);
        expect(personalScheduleInputSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    });
});
