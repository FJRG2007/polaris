/**
 * BUG-0278: a Code session sat on "Starting" for minutes with no events, no
 * error and nothing to press. A start now has a deadline at each stage - the
 * start call, a start lost to a restart, a boot whose agent never came up -
 * and each ends on a sentence the session shows.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    lost: [] as { id: string }[],
    stalled: [] as { id: string; place: string; containerId: string | null }[],
    /** Exit code of the agent-ready probe, or an error when the machine cannot be asked. */
    ready: 1 as number | Error,
    screen: "",
    updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
    update: vi.fn(async (_args: unknown) => ({})),
    findMany: vi.fn(),
    finishSession: vi.fn(async (..._args: unknown[]) => undefined),
    noticeSessionEnded: vi.fn(async (..._args: unknown[]) => undefined),
    endContainerSession: vi.fn(async (_id: string) => null),
    startOnComputer: vi.fn((..._args: unknown[]) => new Promise<void>(() => undefined))
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: { findMany: mocks.findMany, updateMany: mocks.updateMany, update: mocks.update }
    }
}));
vi.mock("@/lib/agents/session-service", async () => {
    const actual = await vi.importActual<typeof import("@/lib/agents/session-service")>(
        "@/lib/agents/session-service"
    );
    return {
        ...actual,
        finishSession: mocks.finishSession,
        sessionPlacement: vi.fn(async (id: string) => ({
            id,
            place: "local",
            hostId: null,
            containerId: `polaris-session-${id}`,
            workdir: "/work",
            state: "starting",
            cli: "opencode",
            surface: "terminal"
        }))
    };
});
vi.mock("@/lib/agents/session-exec", () => ({
    runStaged: vi.fn(async (_ports: unknown, _container: string, command: string) => {
        if (command.includes("capture-pane")) return { code: 0, output: mocks.screen };
        if (mocks.ready instanceof Error) throw mocks.ready;
        return { code: mocks.ready, output: "" };
    })
}));
vi.mock("@/lib/agents/session-ports", async () => {
    const actual = await vi.importActual<typeof import("@/lib/agents/session-ports")>(
        "@/lib/agents/session-ports"
    );
    return { ...actual, withContainerPorts: async (_host: unknown, work: (ports: unknown) => unknown) => work({}) };
});
vi.mock("@/lib/agents/agent-notices", async () => {
    const actual = await vi.importActual<typeof import("@/lib/agents/agent-notices")>(
        "@/lib/agents/agent-notices"
    );
    return { ...actual, noticeSessionEnded: mocks.noticeSessionEnded, clearSessionWaiting: vi.fn(async () => undefined) };
});
vi.mock("@/lib/agents/session-work", async () => {
    const actual = await vi.importActual<typeof import("@/lib/agents/session-work")>(
        "@/lib/agents/session-work"
    );
    return { ...actual, endContainerSession: mocks.endContainerSession };
});
vi.mock("@/lib/computers/computer-sessions", async () => {
    const actual = await vi.importActual<typeof import("@/lib/computers/computer-sessions")>(
        "@/lib/computers/computer-sessions"
    );
    return { ...actual, startOnComputer: mocks.startOnComputer };
});

const deadline = await import("@/lib/agents/session-start-deadline");
const { sweepStalledStarts, startSession } = await import("@/lib/agents/session-runtime");
const { SessionRefusal } = await import("@/lib/agents/session-service");
const { knownAgentText } = await import("@/lib/agents/words");
const enAgents = (await import("../../messages/en-US/agents.json")).default as { text: Record<string, string> };
const esAgents = (await import("../../messages/es-ES/agents.json")).default as { text: Record<string, string> };

/** The `updateMany` that failed a session, with what it wrote. */
const failedWith = (id: string) =>
    mocks.updateMany.mock.calls
        .map(
            ([args]) =>
                args as { where: { id: string; state: string }; data: { state: string; detail: string; error: string } }
        )
        .find((args) => args.where.id === id && args.data.state === "failed");

describe("the words a stalled start ends on", () => {
    it("quotes the boot's own last line, capitalized, and nothing else on the screen", () => {
        const screen = [
            "polaris: preparing this account",
            "polaris: installing opencode. This happens once - the next session starts with it already here.",
            "npm warn deprecated something@1.0.0 /home/node/secret/path",
            ""
        ].join("\n");
        expect(deadline.lastBootLine(screen)).toBe(
            "Installing opencode. This happens once - the next session starts with it already here."
        );
        expect(deadline.bootStalled(screen)).toBe(
            "The agent did not come up within 15 minutes, so Polaris stopped the session. Send a message to try again. Last step: Installing opencode. This happens once - the next session starts with it already here."
        );
        expect(deadline.lastBootLine("npm ERR! /home/node/.npm")).toBeNull();
        expect(deadline.bootStalled("")).toBe(
            "The agent did not come up within 15 minutes, so Polaris stopped the session. Send a message to try again."
        );
    });

    it("bounds a quoted line and strips control characters from it", () => {
        const line = deadline.lastBootLine(`polaris: fetching \u001b[31m${"x".repeat(500)}`);
        expect(line?.length).toBeLessThanOrEqual(200);
        expect(line).not.toContain("\u001b");
    });

    it("says every sentence in the reader's words, in both catalogs", () => {
        const t = ((key: string, params?: Record<string, unknown>) =>
            params ? `${key} ${JSON.stringify(params)}` : key) as Parameters<typeof knownAgentText>[0];
        expect(knownAgentText(t, deadline.START_LOST)).toBe("text.startLost");
        expect(knownAgentText(t, deadline.START_TIMED_OUT)).toBe('text.startTimedOut {"minutes":"10"}');
        expect(knownAgentText(t, deadline.bootStalled(""))).toBe('text.bootStalled {"minutes":"15"}');
        expect(knownAgentText(t, deadline.bootStalled("polaris: starting opencode"))).toBe(
            'text.bootStalledStep {"minutes":"15","step":"Starting opencode"}'
        );
        for (const key of ["startLost", "startTimedOut", "bootStalled", "bootStalledStep"]) {
            expect(enAgents.text[key]).toBeTruthy();
            expect(esAgents.text[key]).toBeTruthy();
        }
        // The English catalog says exactly what the runtime stores.
        expect(enAgents.text.startLost).toBe(deadline.START_LOST);
        expect(enAgents.text.startTimedOut.replace("{minutes}", "10")).toBe(deadline.START_TIMED_OUT);
        expect(enAgents.text.bootStalled.replace("{minutes}", "15")).toBe(deadline.bootStalled(""));
    });
});

describe("sweepStalledStarts", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.lost = [];
        mocks.stalled = [];
        mocks.ready = 1;
        mocks.screen = "";
        mocks.updateMany.mockResolvedValue({ count: 1 });
        mocks.findMany.mockImplementation(async (args: { where: { containerId: unknown } }) =>
            args.where.containerId === null ? mocks.lost : mocks.stalled
        );
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it("fails a start that never got a machine past any start's timeout, with the reason", async () => {
        mocks.lost = [{ id: "lost-1" }];
        const now = new Date("2026-12-03T12:30:00Z");
        expect(await sweepStalledStarts(now)).toBe(1);
        const lostQuery = mocks.findMany.mock.calls[0]?.[0] as { where: { updatedAt: { lt: Date }; state: string } };
        expect(lostQuery.where.state).toBe("starting");
        expect(lostQuery.where.updatedAt.lt.getTime()).toBe(now.getTime() - deadline.ORPHANED_AFTER_MS);
        expect(failedWith("lost-1")?.data.detail).toBe(deadline.START_LOST);
        // The Code thread reads `error`, the list `detail`: both say it.
        expect(failedWith("lost-1")?.data.error).toBe(deadline.START_LOST);
        // Only while it is still starting: one that reported or was stopped meanwhile is left be.
        expect(failedWith("lost-1")?.where.state).toBe("starting");
        expect(mocks.noticeSessionEnded).toHaveBeenCalledWith("lost-1", "failed");
    });

    it("fails a boot whose agent never came up, quoting its last step, and ends its container", async () => {
        mocks.stalled = [{ id: "s-1", place: "local", containerId: "polaris-session-s-1" }];
        mocks.screen = "polaris: preparing this account\npolaris: fetching acme/web\n";
        expect(await sweepStalledStarts(new Date())).toBe(1);
        expect(failedWith("s-1")?.data.detail).toBe(deadline.bootStalled(mocks.screen));
        expect(failedWith("s-1")?.data.detail).toContain("Last step: Fetching acme/web");
        expect(mocks.endContainerSession).toHaveBeenCalledWith("s-1");
    });

    it("leaves an agent that is up but has not reported yet, and does not ask again for a deadline", async () => {
        mocks.stalled = [{ id: "s-2", place: "local", containerId: "polaris-session-s-2" }];
        mocks.ready = 0;
        const now = new Date();
        expect(await sweepStalledStarts(now)).toBe(0);
        expect(failedWith("s-2")).toBeUndefined();
        expect(mocks.update).toHaveBeenCalledWith({ where: { id: "s-2" }, data: { lastProbedAt: now } });
        expect(mocks.endContainerSession).not.toHaveBeenCalled();
        const stalledQuery = mocks.findMany.mock.calls[1]?.[0] as {
            where: { place: unknown; lastEventAt: unknown; startedAt: { lt: Date } };
        };
        expect(stalledQuery.where.lastEventAt).toBeNull();
        expect(stalledQuery.where.place).toEqual({ not: "computer" });
        expect(stalledQuery.where.startedAt.lt.getTime()).toBe(now.getTime() - deadline.BOOT_DEADLINE_MS);
    });

    it("fails one whose machine cannot be asked any more, with the generic boot sentence", async () => {
        mocks.stalled = [{ id: "s-3", place: "local", containerId: "polaris-session-s-3" }];
        mocks.ready = new Error("daemon unreachable at /run/polaris/hostd.sock");
        expect(await sweepStalledStarts(new Date())).toBe(1);
        expect(failedWith("s-3")?.data.detail).toBe(deadline.bootStalled(""));
        // The daemon's words, with its socket path, never reach the session.
        expect(failedWith("s-3")?.data.detail).not.toContain("hostd");
    });

    it("counts nothing when the session moved on between the read and the write", async () => {
        mocks.stalled = [{ id: "s-4", place: "local", containerId: "polaris-session-s-4" }];
        mocks.updateMany.mockResolvedValue({ count: 0 });
        expect(await sweepStalledStarts(new Date())).toBe(0);
        expect(mocks.noticeSessionEnded).not.toHaveBeenCalled();
        expect(mocks.endContainerSession).not.toHaveBeenCalled();
    });
});

describe("startSession", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("refuses a start that never answers, and fails the session with the reason", async () => {
        const session = { id: "c-1", place: "computer" } as Parameters<typeof startSession>[0];
        const started = startSession(session, "token");
        const settled = started.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(deadline.START_TIMEOUT_MS + 1);
        const error = await settled;
        expect(error).toBeInstanceOf(SessionRefusal);
        expect(mocks.finishSession).toHaveBeenCalledWith("c-1", "failed", deadline.START_TIMED_OUT, null);
    });

    it("does not hold a start that finishes in time", async () => {
        mocks.startOnComputer.mockResolvedValueOnce(undefined);
        const session = { id: "c-2", place: "computer" } as Parameters<typeof startSession>[0];
        await expect(startSession(session, "token")).resolves.toBeUndefined();
        expect(mocks.finishSession).not.toHaveBeenCalled();
    });

    it("never puts a session that ended meanwhile back on starting", async () => {
        mocks.startOnComputer.mockResolvedValueOnce(undefined);
        mocks.updateMany.mockResolvedValueOnce({ count: 0 });
        const session = { id: "c-3", place: "computer" } as Parameters<typeof startSession>[0];
        await startSession(session, "token");
        const write = mocks.updateMany.mock.calls.at(-1)?.[0] as { where: { state: unknown }; data: { state: string } };
        expect(write.data.state).toBe("starting");
        expect(write.where.state).toEqual({ notIn: ["stopped", "failed"] });
    });
});
