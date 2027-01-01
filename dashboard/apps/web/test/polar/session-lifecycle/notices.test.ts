/**
 * How a scheduled task's run is told: once, by the first turn end after its
 * own prompt reached the agent, in the owner's language; never for a task
 * whose notices are off; and a turn that failed says so.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { newGoal } from "@/lib/polar/goals";

const store = vi.hoisted(() => ({
    runs: [] as {
        id: string;
        sessionId: string;
        finishedAt: Date | null;
        outcome: string | null;
        status: string;
        createdAt: Date;
        schedule: { id: string; name: string; prompt: string; notify: boolean; createdById: string };
    }[],
    promptAt: null as Date | null,
    goal: null as unknown
}));
const mocks = vi.hoisted(() => ({ notify: vi.fn(), wordsFor: vi.fn() }));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSessionScheduleRun: {
            findMany: vi.fn(async ({ where }: { where: { sessionId: string } }) =>
                store.runs.filter((run) => run.sessionId === where.sessionId && run.finishedAt === null)
            ),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { finishedAt: Date; outcome: string } }) => {
                const run = store.runs.find((entry) => entry.id === where.id && entry.finishedAt === null);
                if (!run) return { count: 0 };
                Object.assign(run, data);
                return { count: 1 };
            })
        },
        agentSession: { findUnique: async () => ({ goal: store.goal }) },
        agentSessionEvent: {
            findFirst: vi.fn(async ({ where }: { where: { createdAt: { gte: Date } } }) =>
                store.promptAt && store.promptAt >= where.createdAt.gte ? { id: "e" } : null
            )
        }
    }
}));
vi.mock("@/lib/agents/session-history", () => ({ syncSessionHistorySoon: vi.fn() }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: mocks.notify }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: mocks.wordsFor }));
vi.mock("@/lib/agents/agent-notices", () => ({
    polarSessionHref: (id: string) => `/polar?session=${id}`,
    sessionPushTag: (id: string) => `agent-session:${id}`
}));

const notices = await import("@/lib/agents/session-schedule-notices");
const { translatorFor } = await import("@/lib/i18n/translate");

const FIRED = new Date("2026-12-01T08:00:00Z");

beforeEach(() => {
    store.runs = [
        {
            id: "r1",
            sessionId: "s",
            finishedAt: null,
            outcome: null,
            status: "queued",
            createdAt: FIRED,
            schedule: { id: "t", name: "Nightly", prompt: "x", notify: true, createdById: "owner" }
        }
    ];
    store.promptAt = null;
    store.goal = null;
    mocks.notify.mockReset().mockResolvedValue({});
    mocks.wordsFor.mockReset().mockImplementation(async () => translatorFor("es-ES", "polar"));
});

describe("a scheduled run", () => {
    it("is not told twice when its work finishes on its own", async () => {
        store.promptAt = FIRED;
        store.goal = newGoal("g", "x", FIRED.getTime(), "merge");
        await notices.noteScheduledTurnsFinished("s", "idle", [{ kind: "turn.end" }]);
        expect(store.runs[0]!.outcome).toBe("done");
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it("reads how a turn ended", () => {
        expect(notices.turnOutcome("idle", [{ kind: "turn.end" }])).toBe("done");
        expect(notices.turnOutcome("idle", [{ kind: "turn.failed" }])).toBe("failed");
        expect(notices.turnOutcome("failed", [{ kind: "session.end" }])).toBe("failed");
        expect(notices.turnOutcome("working", [{ kind: "tool.start" }])).toBeNull();
    });

    it("is not finished by the turn that was running when its message was queued", async () => {
        store.promptAt = new Date(FIRED.getTime() - 1000);
        expect(await notices.noteScheduledTurnsFinished("s", "idle", [{ kind: "turn.end" }])).toBe(0);
        expect(store.runs[0]!.finishedAt).toBeNull();
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it("is finished once by the turn after its prompt, told in the owner's language", async () => {
        store.promptAt = new Date(FIRED.getTime() + 1000);
        const [first, second] = await Promise.all([
            notices.noteScheduledTurnsFinished("s", "idle", [{ kind: "turn.end" }]),
            notices.noteScheduledTurnsFinished("s", "idle", [{ kind: "turn.end" }])
        ]);
        expect(first + second).toBe(1);
        expect(mocks.wordsFor).toHaveBeenCalledWith("owner", "polar");
        const sent = mocks.notify.mock.calls[0]![0];
        expect(sent).toMatchObject({ userId: "owner", event: notices.SCHEDULE_EVENT, level: "success" });
        expect(sent.title).toBe("Tarea programada terminada: Nightly");
        expect(store.runs[0]).toMatchObject({ outcome: "done" });
    });

    it("says a failed turn failed", async () => {
        store.promptAt = new Date(FIRED.getTime() + 1000);
        await notices.noteScheduledTurnsFinished("s", "idle", [{ kind: "turn.failed" }]);
        expect(mocks.notify.mock.calls[0]![0]).toMatchObject({ level: "danger" });
        expect(store.runs[0]).toMatchObject({ outcome: "failed" });
    });

    it("is finished by the session ending, prompt or not, and silent when notices are off", async () => {
        store.runs[0]!.schedule.notify = false;
        expect(await notices.noteScheduledTurnsFinished("s", "stopped", [{ kind: "session.end" }])).toBe(0);
        expect(store.runs[0]!.finishedAt).toBeInstanceOf(Date);
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it("tells a firing that could not run in the owner's words, not the stored English", async () => {
        await notices.noticeScheduleProblem({ id: "t", createdById: "owner", name: "Nightly", prompt: "x" }, "failed", "ssh failed on host");
        const sent = mocks.notify.mock.calls[0]![0];
        expect(sent.title).toBe("Una tarea programada no se ejecutó: Nightly");
        expect(sent.body).not.toContain("ssh");
    });
});
