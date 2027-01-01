/** The session's machine route: whose it is, going back to a saved one, copies
 *  and a new session on a saved one. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "00000000-0000-4000-8000-00000000c001";
const SAVED = "00000000-0000-4000-8000-00000000c002";

const state = vi.hoisted(() => ({
    manage: true,
    session: { state: "idle", repoId: "repo" as string | null },
    startedFromId: null as string | null,
    later: [] as (() => Promise<unknown>)[],
    builtFrom: [] as (string | null)[]
}));
const saved = vi.hoisted(() => ({
    SAVED_NAME_MAX: 60,
    listSaved: vi.fn(),
    prepareSave: vi.fn(),
    deleteSaved: vi.fn()
}));
const runtime = vi.hoisted(() => ({ rebuildSessionMachine: vi.fn() }));
const fork = vi.hoisted(() => vi.fn());
const startLike = vi.hoisted(() => vi.fn());
const say = vi.hoisted(() => vi.fn(async () => undefined));

const table = {
    findUnique: async () => ({ startedFromId: state.startedFromId }),
    upsert: async ({ update }: { update: { startedFromId?: string | null } }) => {
        if (update.startedFromId !== undefined) state.startedFromId = update.startedFromId;
        return {};
    },
    updateMany: async ({ data }: { data: { startedFromId: string | null } }) => {
        state.startedFromId = data.startedFromId;
        return { count: 1 };
    }
};
vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findFirst: async ({ where }: { where: { startedById: string } }) =>
                where.startedById === "me" ? { id: SESSION } : null,
            findUnique: async () => state.session
        }
    }
}));
vi.mock("@/lib/agents/machine/db", () => ({
    machineDb: () => ({ agentMachine: table }),
    pausedSessionIds: async () => new Set<string>()
}));
vi.mock("@/lib/agents/machine/saved", () => saved);
vi.mock("@/lib/agents/machine/share", () => ({
    SHARE_PASSWORD_MAX: 128,
    SHARE_PASSWORD_MIN: 6,
    createShare: vi.fn(),
    revokeShare: vi.fn(async () => false)
}));
vi.mock("@/lib/agents/machine/console", () => ({ machineConsole: async () => "" }));
vi.mock("@/lib/agents/machine/view", () => ({ machineView: async () => ({ kind: "none" }) }));
vi.mock("@/lib/agents/machine/shape", () => ({ sessionShape: async () => ({ cpus: 2, memoryMb: 4096 }) }));
vi.mock("@/lib/agents/machine/engine", () => ({ machineSupported: async () => true, resizeEngine: vi.fn() }));
vi.mock("@/lib/agents/machine/pause", () => ({
    machineTarget: async () => ({ hostId: null, name: "c" }),
    pauseMachine: vi.fn(async () => null),
    wakeMachine: vi.fn()
}));
vi.mock("@/lib/agents/session-runtime", () => runtime);
vi.mock("@/lib/agents/session-service", () => ({ addSessionMessage: say }));
vi.mock("@/components/agents/sessions/actions", () => ({ forkSessionAction: fork }));
vi.mock("@/lib/polar/code", () => ({ polarCodeStartLike: startLike }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/session", () => ({ userHasManage: async () => state.manage }));
vi.mock("next/server", () => ({ after: (work: () => Promise<unknown>) => state.later.push(work) }));

import type { SessionUser } from "@/lib/session";
import { startingFromId } from "@/lib/agents/machine/saved-image";
import { codeMachineAction, codeMachineRead } from "@/lib/polar/code-machine";

const me = { id: "me" } as SessionUser;
const other = { id: "other" } as SessionUser;
const entry = { id: SAVED, name: "Tools", ready: true, sameServer: true };

beforeEach(() => {
    vi.clearAllMocks();
    state.manage = true;
    state.session = { state: "idle", repoId: "repo" };
    state.startedFromId = null;
    state.later = [];
    state.builtFrom = [];
    saved.listSaved.mockResolvedValue([entry]);
    runtime.rebuildSessionMachine.mockResolvedValue(true);
});

describe("whose machine it is", () => {
    it("is closed to somebody who did not start the session", async () => {
        expect(await codeMachineRead(other, { sessionId: SESSION })).toEqual({ error: "machine.errors.notYours" });
        for (const action of ["pause", "resume"])
            expect(await codeMachineAction(other, { action, sessionId: SESSION })).toEqual({
                error: "machine.errors.notYours"
            });
        expect(await codeMachineAction(other, { action: "restore", sessionId: SESSION, savedId: SAVED })).toEqual({
            error: "machine.errors.notYours"
        });
        expect(runtime.rebuildSessionMachine).not.toHaveBeenCalled();
    });

    it("is closed to somebody who may not run agents any more", async () => {
        state.manage = false;
        expect(await codeMachineAction(me, { action: "pause", sessionId: SESSION })).toEqual({
            error: "machine.errors.notYours"
        });
        expect(await codeMachineRead(me, { only: "saved" })).toEqual({ error: "machine.errors.notYours" });
    });

    it("lists the saved machines with no session", async () => {
        expect(await codeMachineRead(me, { only: "saved" })).toEqual({ saved: [entry] });
        expect(saved.listSaved).toHaveBeenCalledWith("me", null);
        expect(await codeMachineRead(me, { only: "console" })).toEqual({ error: "machine.errors.invalid" });
    });
});

describe("restoring", () => {
    const restore = () => codeMachineAction(me, { action: "restore", sessionId: SESSION, savedId: SAVED });

    it("rebuilds an idle session from the saved machine", async () => {
        expect(await restore()).toEqual({});
        expect(state.startedFromId).toBe(SAVED);
        expect(runtime.rebuildSessionMachine).toHaveBeenCalledWith(SESSION);
    });

    it("refuses while working, one that is gone and one on another server", async () => {
        state.session = { state: "working", repoId: "repo" };
        expect(await restore()).toEqual({ error: "machine.errors.running" });
        state.session = { state: "idle", repoId: "repo" };
        saved.listSaved.mockResolvedValue([]);
        expect(await restore()).toEqual({ error: "machine.errors.noSaved" });
        saved.listSaved.mockResolvedValue([{ ...entry, sameServer: false }]);
        expect(await restore()).toEqual({ error: "machine.errors.elsewhere" });
        expect(runtime.rebuildSessionMachine).not.toHaveBeenCalled();
    });

    it("goes back to the machine it had when the rebuild fails", async () => {
        state.startedFromId = "before";
        runtime.rebuildSessionMachine.mockRejectedValueOnce(new Error("no"));
        expect(await restore()).toEqual({ error: "machine.errors.failed" });
        expect(state.startedFromId).toBe("before");
        expect(runtime.rebuildSessionMachine).toHaveBeenCalledTimes(2);
    });
});

describe("copying", () => {
    const copy = (count: number) => codeMachineAction(me, { action: "copy", sessionId: SESSION, count });

    it("saves once and forks each copy from it", async () => {
        saved.prepareSave.mockResolvedValue({ id: SAVED, run: async () => true });
        fork.mockImplementation(async () => {
            state.builtFrom.push(startingFromId());
            return {};
        });
        expect(await copy(3)).toEqual({});
        await state.later[0]!();
        expect(state.builtFrom).toEqual([SAVED, SAVED, SAVED]);
        expect(saved.prepareSave).toHaveBeenCalledWith("me", SESSION, "copy", true);
        expect(say).not.toHaveBeenCalled();
    });

    it("says so in the thread when the machine cannot be saved", async () => {
        saved.prepareSave.mockResolvedValue({ id: SAVED, run: async () => false });
        await copy(1);
        await state.later[0]!();
        expect(fork).not.toHaveBeenCalled();
        expect(say).toHaveBeenCalledWith(SESSION, "system", "machine.copies.failed");
    });

    it("refuses more than five, and a session with no repository", async () => {
        expect(await copy(6)).toEqual({ error: "machine.errors.invalid" });
        state.session = { state: "idle", repoId: null };
        expect(await copy(1)).toEqual({ error: "machine.errors.noRepo" });
    });
});

describe("starting from a saved machine", () => {
    const start = () => codeMachineAction(me, { action: "start", sessionId: SESSION, savedId: SAVED });

    it("starts a session like this one on it", async () => {
        startLike.mockImplementation(async () => {
            state.builtFrom.push(startingFromId());
            return { id: "new" };
        });
        expect(await start()).toEqual({ id: "new" });
        expect(state.builtFrom).toEqual([SAVED]);
    });

    it("takes none the person does not have", async () => {
        saved.listSaved.mockResolvedValue([]);
        expect(await start()).toEqual({ error: "machine.errors.noSaved" });
        expect(startLike).not.toHaveBeenCalled();
    });
});
