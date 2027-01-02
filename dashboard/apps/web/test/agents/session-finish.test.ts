/**
 * A session left to finish on its own, end to end over a stored row: its goal
 * ends, the pull request opens with the person's account, and it is merged
 * once GitHub reports it green - or it stops and the person is told why.
 */

import * as goals from "@/lib/polar/goals";
import type { FinishMode } from "@/lib/polar/finish";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-0000000000aa";

const world = vi.hoisted(() => ({
    row: null as {
        goal: any;
        state: string;
        startedById: string | null;
        place?: string;
        permissionMode?: string | null;
    } | null,
    sent: vi.fn(async (..._: unknown[]) => undefined),
    delivered: vi.fn(async (..._: unknown[]) => ({ outcome: "reopened" })),
    online: true,
    interrupted: vi.fn(async (..._: unknown[]) => undefined),
    mayRun: true,
    scheduled: 0,
    inRun: 0,
    heard: 1,
    lastEvent: "prompt",
    first: vi.fn(async (..._: unknown[]) => undefined),
    judged: null as unknown,
    agentRuns: 0,
    pull: { state: "open", draft: false } as { state: string; draft: boolean } | null,
    checks: [] as { name: string; status: string; conclusion: string | null }[],
    mergeableState: "clean",
    review: null as { state: string; verdict: string | null } | null,
    ship: {
        kind: "opened",
        pull: { number: 7, url: "u", title: "t", state: "open", draft: false }
    } as any,
    merge: vi.fn(),
    update: vi.fn(async () => "updated"),
    idle: [] as {
        id: string;
        state?: string;
        turnFailedAt?: Date;
        lastEventAt?: Date;
        finishedAt?: Date;
        place?: string;
        runnerId?: string;
    }[],
    asked: null as any,
    notice: vi.fn(async () => undefined),
    pullNotice: vi.fn(async () => undefined),
    open: vi.fn(),
    push: vi.fn(async () => ({ kind: "pushed", commits: 1, branch: "polaris/x" })),
    setting: "enabled" as string | null
}));

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null },
    prisma: {
        agentSession: {
            findMany: async (args: any) => {
                world.asked = args;
                return world.idle;
            },
            findUnique: async () => (world.row ? structuredClone(world.row) : null),
            updateMany: async ({ where, data }: any) => {
                const goal = world.row?.goal;
                for (const clause of where.AND ?? (where.goal ? [{ goal: where.goal }] : [])) {
                    const at = clause.goal.path.reduce(
                        (value: any, key: string) => value?.[key],
                        goal
                    );
                    if (at !== clause.goal.equals) return { count: 0 };
                }
                world.row!.goal = data.goal;
                return { count: 1 };
            }
        },
        agentSessionMessage: { findFirst: async () => ({ body: "Fix the login" }) },
        agentSessionEvent: {
            count: async () => world.heard,
            findFirst: async () => ({ kind: world.lastEvent })
        },
        agentSessionScheduleRun: { count: async () => world.scheduled },
        agentOrchestrationRun: { count: async () => world.inRun },
        polarAgentRun: { count: async () => world.agentRuns },
        sessionPullFacts: { findFirst: async () => ({ review: "none", unresolvedComments: 0 }) },
        sessionReview: { findMany: async () => (world.review ? [world.review] : []) }
    }
}));
vi.mock("@/lib/agents/session-goal", () => ({
    judgeSessionGoal: async () => world.judged,
    sendGoalTurn: world.sent,
    sessionGoal: async () => world.row?.goal ?? null,
    setSessionGoal: vi.fn(async (_id: string, condition: string, now: number, mode: FinishMode) => {
        world.row!.goal = goals.newGoal("new", condition, now, mode);
    })
}));
vi.mock("@/lib/agents/schedule-events", () => ({
    ownerMayRun: async (id: string) => (world.mayRun ? { id, isAdmin: false } : null)
}));
vi.mock("@/lib/computers/computer-service", () => ({
    computerFor: async () => ({ online: world.online })
}));
vi.mock("@/lib/agents/session-deliver", () => ({ deliverIntoSession: world.delivered }));
vi.mock("@/lib/agents/session-runtime", () => ({
    interruptSession: world.interrupted,
    deliverFirstPrompt: world.first
}));
vi.mock("@/lib/agents/session-service", () => ({
    sessionViewById: async () => ({
        id: SESSION,
        title: "Login",
        repoFullName: "acme/app",
        branch: "polaris/x"
    })
}));
vi.mock("@/lib/agents/session-review", () => ({
    shipDeps: { push: world.push },
    shipBlocked: () => (world.setting === "disabled" ? "readOnly" : null),
    sessionPushSetting: async () => world.setting,
    pullRequestToken: async (userId: string) => `token-of-${userId}`,
    pullRequestDraft: () => ({ title: "Login", body: "Asked" }),
    openSessionPullRequest: world.open
}));
vi.mock("@/lib/agents/agent-notices", () => ({
    noticeSessionFinish: world.notice,
    noticeSessionPull: world.pullNotice,
    polarSessionHref: (id: string) => `/polar?session=${id}`
}));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example" }));
vi.mock("@/lib/github-service", () => ({
    readPullRequest: async () => world.pull,
    pullRequestChecks: async () => ({
        sha: "abc",
        checks: world.checks,
        mergeableState: world.mergeableState
    }),
    mergePullRequest: world.merge,
    updatePullRequestBranch: world.update
}));

const finish = await import("@/lib/agents/session-finish");

function given(mode: FinishMode, over: Partial<goals.PolarGoal> = {}, state = "idle") {
    const goal = goals.newGoal("g1", "x", Date.now() - 60 * 60_000, mode);
    world.row = { goal: { ...goal, ...over }, state, startedById: OWNER };
}
const met = { status: "met" as const, verdict: "met" as const, endedAt: 1 };
const openedAt = (mode: FinishMode, minutesAgo: number) => ({
    ...met,
    finish: {
        mode,
        status: "opened" as const,
        number: 7,
        at: Date.now() - minutesAgo * 60_000,
        reason: null,
        head: "abc"
    }
});
const now = () => world.row!.goal.finish;

beforeEach(() => {
    vi.clearAllMocks();
    world.judged = null;
    world.agentRuns = 0;
    world.mayRun = true;
    world.scheduled = 0;
    world.inRun = 0;
    world.heard = 1;
    world.lastEvent = "prompt";
    world.pull = { state: "open", draft: false };
    world.checks = [{ name: "test", status: "completed", conclusion: "success" }];
    world.mergeableState = "clean";
    world.review = null;
    world.setting = "enabled";
    world.idle = [{ id: SESSION }];
    world.update.mockResolvedValue("updated");
    world.open.mockResolvedValue({
        kind: "opened",
        pull: { number: 7, url: "u", title: "t", state: "open", draft: false }
    });
    world.merge.mockResolvedValue({ ok: true });
});

describe("settleTurn", () => {
    it("opens the pull request with the person's own account once the work is done", async () => {
        given("pull", met);
        world.judged = world.row!.goal;
        await finish.settleTurn(SESSION);
        expect(world.open).toHaveBeenCalledOnce();
        const deps = world.open.mock.calls[0]![3];
        expect(await deps.token("acme")).toBe(`token-of-${OWNER}`);
        expect(now()).toMatchObject({ status: "opened", number: 7 });
        expect(world.notice).not.toHaveBeenCalled();
        expect(world.pullNotice).toHaveBeenCalledWith(SESSION, "pr_ready", { prNumber: 7 });
    });

    it("ships nothing while the goal goes on, waits on a person, or nobody left it alone", async () => {
        given("pull", { verdict: "not_met" });
        world.judged = world.row!.goal;
        await finish.settleTurn(SESSION);
        world.judged = null;
        await finish.settleTurn(SESSION);
        given("pull", met);
        delete world.row!.goal.finish;
        await finish.settleTurn(SESSION);
        expect(world.open).not.toHaveBeenCalled();
    });

    it("opens unfinished work too, says it is, and calls the person", async () => {
        given("merge", { status: "limit", verdict: "limit", endedAt: 1, reason: "two tests fail" });
        world.judged = world.row!.goal;
        await finish.settleTurn(SESSION);
        expect(world.open.mock.calls[0]![2].body).toContain("two tests fail");
        expect(now()).toMatchObject({ status: "stopped", reason: "limit", number: 7 });
        expect(world.notice).toHaveBeenCalledWith(SESSION, "stopped", {
            reason: "limit",
            number: 7
        });
        await finish.followFinish(SESSION, "acme/app");
        expect(world.merge).not.toHaveBeenCalled();
    });

    it("pushes again after a turn that fixed the pull request", async () => {
        given("merge", openedAt("merge", 30));
        const before = now().at;
        await finish.settleTurn(SESSION);
        expect(world.open).toHaveBeenCalledOnce();
        expect(now().status).toBe("opened");
        expect(now().at).toBeGreaterThan(before);
    });

    it.each([
        [0, 1],
        [1, 0]
    ])(
        "with nothing to change and %i always-on runs behind it, gives %i notices",
        async (runs, notices) => {
            given("pull", met);
            world.judged = world.row!.goal;
            world.agentRuns = runs;
            world.open.mockResolvedValue({ kind: "refused", reason: "noChanges" });
            await finish.settleTurn(SESSION);
            expect(now()).toMatchObject({ status: "stopped", reason: "noChanges" });
            expect(world.notice).toHaveBeenCalledTimes(notices);
        }
    );

    it("only pushes the branch when that was what was asked", async () => {
        given("branch", met);
        world.judged = world.row!.goal;
        await finish.settleTurn(SESSION);
        expect(world.push).toHaveBeenCalledOnce();
        expect(world.open).not.toHaveBeenCalled();
        expect(now().status).toBe("saved");
    });

    it("says so when the branch could not be pushed", async () => {
        given("pull", met);
        world.judged = world.row!.goal;
        world.open.mockResolvedValue({ kind: "refused", reason: "push", pushReason: "rejected" });
        await finish.settleTurn(SESSION);
        expect(world.notice).toHaveBeenCalledWith(SESSION, "stopped", {
            reason: "push",
            number: null
        });
    });

    it("is asked again, and never called saved, while its computer is away", async () => {
        given("branch", met);
        world.judged = world.row!.goal;
        world.push.mockResolvedValueOnce({
            kind: "kept",
            reason: "unreachable",
            commits: 0,
            branch: "polaris/x"
        } as never);
        await finish.settleTurn(SESSION);
        expect(now().status).toBe("working");
        expect(world.notice).not.toHaveBeenCalled();
        given("pull", met);
        world.judged = world.row!.goal;
        world.open.mockResolvedValue({ kind: "refused", reason: "push", pushReason: "unreachable" });
        await finish.settleTurn(SESSION);
        expect(now().status).toBe("working");
        expect(world.notice).not.toHaveBeenCalled();
    });
});

describe("followFinish", () => {
    it("merges the commit whose checks passed", async () => {
        given("merge", openedAt("merge", 10));
        await finish.followFinish(SESSION, "acme/app");
        expect(world.merge).toHaveBeenCalledOnce();
        expect(world.merge).toHaveBeenCalledWith(
            "acme",
            "app",
            7,
            { method: "squash", sha: "abc" },
            `token-of-${OWNER}`
        );
        expect(now().status).toBe("merged");
    });

    it("never merges one that was only to be opened", async () => {
        given("pull", openedAt("pull", 10));
        await finish.followFinish(SESSION, "acme/app");
        expect(world.merge).not.toHaveBeenCalled();
    });

    it.each([
        [
            "a failing check",
            () => (world.checks = [{ name: "t", status: "completed", conclusion: "failure" }])
        ],
        ["the agent working", () => (world.row!.state = "working")],
        [
            "a review asking for changes",
            () => (world.review = { state: "complete", verdict: "changes_requested" })
        ],
        ["a review still running", () => (world.review = { state: "running", verdict: null })]
    ])("does not merge over %s", async (_, change) => {
        given("merge", openedAt("merge", 10));
        change();
        await finish.followFinish(SESSION, "acme/app");
        expect(world.merge).not.toHaveBeenCalled();
        expect(now().status).toBe("opened");
    });

    it("tries the ways a repository allows, in order", async () => {
        given("merge", openedAt("merge", 10));
        world.merge.mockResolvedValueOnce({
            ok: false,
            reason: "notMergeable",
            message: "Squash merges are not allowed"
        });
        await finish.followFinish(SESSION, "acme/app");
        expect(world.merge.mock.calls.map((call) => call[3].method)).toEqual(["squash", "merge"]);
        expect(now().status).toBe("merged");
    });

    it("stops and tells the person their account cannot merge", async () => {
        given("merge", openedAt("merge", 10));
        world.merge.mockResolvedValue({ ok: false, reason: "notAllowed", message: "" });
        await finish.followFinish(SESSION, "acme/app");
        expect(now()).toMatchObject({ status: "stopped", reason: "refused" });
        expect(world.notice).toHaveBeenCalledOnce();
    });

    it("decides again later when the branch moved under it", async () => {
        given("merge", openedAt("merge", 10));
        world.merge.mockResolvedValue({ ok: false, reason: "conflict", message: "" });
        await finish.followFinish(SESSION, "acme/app");
        expect(now().status).toBe("opened");
    });

    it("updates a branch that fell behind instead of merging it", async () => {
        given("merge", openedAt("merge", 10));
        world.mergeableState = "behind";
        await finish.followFinish(SESSION, "acme/app");
        expect(world.update).toHaveBeenCalledWith("acme", "app", 7, "abc", `token-of-${OWNER}`);
        expect(world.merge).not.toHaveBeenCalled();
        expect(now().status).toBe("opened");
    });

    it("waits for the checks of a commit somebody else pushed before merging it", async () => {
        const opened = openedAt("merge", 30);
        given("merge", { ...opened, finish: { ...opened.finish, head: "older" } });
        world.checks = [];
        await finish.followFinish(SESSION, "acme/app");
        await finish.followFinish(SESSION, "acme/app");
        expect(world.merge).not.toHaveBeenCalled();
        expect(now()).toMatchObject({ status: "opened", head: "abc" });
        expect(now().at).toBeGreaterThan(opened.finish.at);
    });

    it("stops and tells the person when the branch cannot be brought up to date", async () => {
        given("merge", openedAt("merge", 10));
        world.mergeableState = "behind";
        world.update.mockResolvedValue("refused");
        await finish.followFinish(SESSION, "acme/app");
        expect(now()).toMatchObject({ status: "stopped", reason: "behind" });
        expect(world.notice).toHaveBeenCalledWith(SESSION, "stopped", {
            reason: "behind",
            number: 7
        });
    });

    it("tries again later when the update got no answer", async () => {
        given("merge", openedAt("merge", 10));
        world.mergeableState = "behind";
        world.update.mockResolvedValue("later");
        await finish.followFinish(SESSION, "acme/app");
        expect(now().status).toBe("opened");
        expect(world.notice).not.toHaveBeenCalled();
    });
});

describe("sweepFinishes", () => {
    const ended = (minutesAgo: number) => ({ ...met, endedAt: Date.now() - minutesAgo * 60_000 });

    it("looks only at idle sessions with work still to ship", async () => {
        world.idle = [];
        await finish.sweepFinishes();
        expect(world.asked.where).toMatchObject({
            state: "idle",
            goal: { path: ["finish", "status"], equals: "working" }
        });
        expect(world.asked.take).toBeGreaterThan(0);
    });

    it("ships work whose first try failed", async () => {
        given("pull", ended(10));
        world.judged = world.row!.goal;
        await finish.sweepFinishes();
        expect(world.open).toHaveBeenCalledOnce();
        expect(now().status).toBe("opened");
    });

    it("keeps trying for an hour, then stops and tells the person", async () => {
        world.open.mockRejectedValue(new Error("GitHub is away"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        given("pull", ended(10));
        world.judged = world.row!.goal;
        await finish.sweepFinishes();
        expect(now().status).toBe("working");
        expect(world.notice).not.toHaveBeenCalled();
        given("pull", ended(90));
        world.judged = world.row!.goal;
        await finish.sweepFinishes();
        expect(now()).toMatchObject({ status: "stopped", reason: "github" });
        expect(world.notice).toHaveBeenCalledOnce();
        quiet.mockRestore();
    });
});

describe("unattendedAnswer", () => {
    it("answers while nobody is there, and leaves the question to the person otherwise", async () => {
        given("merge");
        expect((await finish.unattendedAnswer(SESSION, "questions"))?.answer.feedback).toContain(
            "Nobody"
        );
        expect((await finish.unattendedAnswer(SESSION, "plan"))?.status).toBe("allow");
        given("merge", {
            ...met,
            finish: { mode: "merge", status: "merged", number: 7, at: 1, reason: null }
        });
        expect(await finish.unattendedAnswer(SESSION, "questions")).toBeNull();
        world.row!.goal = null;
        expect(await finish.unattendedAnswer(SESSION, "questions")).toBeNull();
    });
});

describe("a turn that fails with nobody there", () => {
    const MINUTE = 60_000;
    const failed = (minutesAgo: number) => {
        world.idle = [{ id: SESSION, turnFailedAt: new Date(Date.now() - minutesAgo * MINUTE) }];
    };

    it("is sent again, and only once however many sweeps see it", async () => {
        given("pull", { verdict: "not_met" });
        failed(6);
        await Promise.all([finish.sweepFinishes(), finish.sweepFinishes()]);
        expect(world.sent).toHaveBeenCalledOnce();
        expect(now().retry.count).toBe(1);
        expect(now().status).toBe("working");
    });

    it("never gives the work up, however long the provider is down", async () => {
        given("pull", { verdict: "not_met" });
        const start = Date.now();
        for (let minute = 0; minute < 12 * 60; minute += 5) {
            const at = start + minute * MINUTE;
            // Every try fails at once.
            const last = now().retry?.at ?? start;
            world.idle = [{ id: SESSION, turnFailedAt: new Date(last) }];
            await finish.sweepFinishes(at);
        }
        expect(now().status).toBe("working");
        expect(world.notice).not.toHaveBeenCalled();
        expect(world.open).not.toHaveBeenCalled();
        expect(world.sent.mock.calls.length).toBeGreaterThan(10);
        expect(world.sent.mock.calls.length).toBeLessThan(20);
    });

    it("waits its turn, and is not judged meanwhile", async () => {
        given("pull", { verdict: "not_met" });
        failed(2);
        await finish.sweepFinishes();
        expect(world.sent).not.toHaveBeenCalled();
        expect(now().status).toBe("working");
    });

    it("is not sent for somebody who may no longer run sessions, nor while held", async () => {
        given("pull", { verdict: "not_met" });
        failed(10);
        world.mayRun = false;
        await finish.sweepFinishes();
        world.mayRun = true;
        given("pull", { verdict: "not_met", pausedAt: 1 });
        await finish.sweepFinishes();
        expect(world.sent).not.toHaveBeenCalled();
    });

    it("leaves a session resting until its limit resets or its time comes", async () => {
        world.idle = [];
        await finish.sweepFinishes();
        expect(world.asked.where).toMatchObject({ limitWaitUntil: null, goalWakeAt: null });
    });
});

describe("a task that never reached its agent", () => {
    it("is sent again whole, and no turn is judged", async () => {
        given("pull", { verdict: null });
        world.heard = 0;
        world.idle = [{ id: SESSION }];
        await finish.sweepFinishes(now().at + 10 * 60_000);
        expect(world.first).toHaveBeenCalledWith(SESSION, "Fix the login");
        expect(world.open).not.toHaveBeenCalled();
    });
});

describe("sweepStalled", () => {
    it("leaves a tool that is asking to sign in to its person", async () => {
        given("pull", { verdict: "not_met" }, "waiting");
        world.lastEvent = "signin.needed";
        world.idle = [{ id: SESSION, state: "waiting", lastEventAt: ago(300) }];
        await finish.sweepStalled();
        expect(world.interrupted).not.toHaveBeenCalled();
    });

    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

    it("stops a turn that hung and asks for it again", async () => {
        given("pull", { verdict: "not_met" }, "working");
        world.idle = [{ id: SESSION, state: "working", lastEventAt: ago(100) }];
        await finish.sweepStalled();
        expect(world.interrupted).toHaveBeenCalledOnce();
        expect(world.sent).toHaveBeenCalledOnce();
    });

    it("starts a machine that ended again, and gives up only after several in a row", async () => {
        given("pull", { verdict: "not_met" }, "failed");
        const ended = [{ id: SESSION, state: "failed", finishedAt: ago(70) }];
        world.idle = ended;
        await finish.sweepStalled();
        expect(world.delivered).toHaveBeenCalledWith(SESSION, OWNER, expect.any(String));
        world.row!.goal.finish.retry = { count: 6, at: Date.now() - 65 * 60_000 };
        await finish.sweepStalled();
        expect(world.delivered).toHaveBeenCalledOnce();
        expect(now()).toMatchObject({ status: "stopped", reason: "machine" });
        expect(world.notice).toHaveBeenCalledOnce();
    });
});

describe("sweepStalled on the person's own computer", () => {
    it("waits for one that is off without using up a try, then starts it again", async () => {
        given("pull", { verdict: "not_met" }, "failed");
        world.idle = [
            {
                id: SESSION,
                state: "failed",
                finishedAt: new Date(Date.now() - 70 * 60_000),
                place: "computer",
                runnerId: "r1"
            }
        ];
        world.online = false;
        await finish.sweepStalled();
        expect(world.delivered).not.toHaveBeenCalled();
        expect(world.row!.goal.finish.retry).toBeUndefined();
        world.online = true;
        await finish.sweepStalled();
        expect(world.delivered).toHaveBeenCalledOnce();
    });
});

describe("unattendedPermission", () => {
    const ask = (tool: string, input: unknown) =>
        finish.unattendedPermission(SESSION, tool, input);

    it("leaves a permission to the person when they are there", async () => {
        given("pull");
        delete world.row!.goal.finish;
        expect(await ask("Bash", { command: "ls" })).toBeNull();
    });

    it("answers for what a schedule started, and for a run that finishes alone", async () => {
        given("pull");
        world.row!.goal = null;
        world.row!.place = "local";
        world.row!.permissionMode = "ask";
        world.scheduled = 1;
        expect((await ask("Bash", { command: "sudo reboot" }))?.status).toBe("deny");
        expect((await finish.unattendedAnswer(SESSION, "questions"))?.status).toBe("deny");
        world.scheduled = 0;
        world.inRun = 1;
        expect((await finish.unattendedAnswer(SESSION, "plan"))?.status).toBe("allow");
    });

    it("allows everything with full access, and in a container nobody restricted", async () => {
        given("pull");
        world.row!.place = "local";
        expect((await ask("Bash", { command: "rm -rf build" }))?.status).toBe("allow");
        world.row!.place = "host";
        world.row!.permissionMode = "full";
        expect((await ask("Bash", { command: "rm -rf build" }))?.status).toBe("allow");
    });

    it.each(["ask", "edits", "auto"])(
        "in %s, lets ordinary work through and refuses the rest at once, in words",
        async (mode) => {
            given("pull");
            world.row!.place = "local";
            world.row!.permissionMode = mode;
            expect((await ask("Edit", { file_path: "src/a.ts" }))?.status).toBe("allow");
            expect((await ask("Bash", { command: "npm test" }))?.status).toBe("allow");
            const refused = await ask("Bash", { command: "sudo rm -rf /" });
            expect(refused?.status).toBe("deny");
            expect(refused?.answer.feedback).toContain("another way");
        }
    );

    it("is careful on a person's own server unless told otherwise", async () => {
        given("pull");
        world.row!.place = "host";
        expect((await ask("Bash", { command: "sudo reboot" }))?.status).toBe("deny");
    });
});

describe("changeFinish", () => {
    it("changes the end of work under way without losing its place", async () => {
        given("pull", { turns: 4 });
        await finish.changeFinish(SESSION, "merge");
        expect(world.row!.goal).toMatchObject({
            id: "g1",
            turns: 4,
            finish: { mode: "merge", status: "working" }
        });
    });

    it("hands it back, so nothing is opened or merged", async () => {
        given("merge", openedAt("merge", 10));
        await finish.changeFinish(SESSION, null);
        await finish.followFinish(SESSION, "acme/app");
        expect(world.merge).not.toHaveBeenCalled();
    });

    it("starts from what the session was last asked when it had no goal", async () => {
        world.row = { goal: null, state: "idle", startedById: OWNER };
        await finish.changeFinish(SESSION, "pull");
        expect(world.row.goal.condition).toContain("Fix the login");
        expect(now().mode).toBe("pull");
    });
});
