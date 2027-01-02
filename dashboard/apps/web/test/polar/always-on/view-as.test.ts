/**
 * Somebody viewing as another account looks and changes nothing: not the
 * account's agents, nor the working copy of its code sessions.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "00000000-0000-4000-8000-000000000001";

const state = vi.hoisted(() => ({
    user: { id: "owner", viewingAs: null as string | null },
    service: {
        listAlwaysOn: vi.fn(async () => []),
        switchableAgents: vi.fn(async () => []),
        createAlwaysOn: vi.fn(async () => ({ id: "agent" })),
        agentDetail: vi.fn(async () => ({ id: "agent" })),
        updateAlwaysOn: vi.fn(async () => null),
        deleteAlwaysOn: vi.fn(async () => null)
    },
    write: vi.fn(async () => ({ ok: true })),
    look: vi.fn(async () => ({ ok: true }))
}));

vi.mock("@/lib/polar/access", async () => {
    const { NextResponse } = await import("next/server");
    return {
        polarCaller: async () => state.user,
        polarWriter: async () =>
            state.user.viewingAs
                ? NextResponse.json({ error: "view_as" }, { status: 403 })
                : state.user
    };
});
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => state.user,
    requirePermission: async () => state.user
}));
vi.mock("@/lib/same-origin", () => ({ sameOrigin: () => true, sameOriginRead: () => true }));
vi.mock("@/lib/polar/shelf", () => ({ polarShelfOrg: async () => ({ orgId: null }) }));
vi.mock("@/lib/polar/always-on/service", () => state.service);
vi.mock("@/lib/agents/session-service", () => ({ getSession: async () => ({ id: SESSION }) }));
vi.mock("@/lib/agents/session-checkout", () => ({
    writeSessionFile: state.write,
    makeSessionFolder: state.write,
    moveSessionPath: state.write,
    deleteSessionPaths: state.write,
    gitPaths: state.write,
    commitSession: state.write,
    syncSession: state.write,
    switchSessionBranch: state.write,
    bringSession: state.write,
    unbringSession: state.write,
    halfwaySession: state.write,
    sessionBranches: state.look,
    sessionBlame: state.look,
    sessionHistory: state.look,
    sessionCommit: state.look,
    searchSession: state.look,
    sessionGitStatus: state.look
}));

const list = await import("@/app/api/polar/always-on/route");
const one = await import("@/app/api/polar/always-on/[id]/route");
const checkout = await import("@/app/api/agents/sessions/checkout/[op]/route");

const post = (body: unknown) =>
    new Request("https://polaris.example/x", { method: "POST", body: JSON.stringify(body) });
const at = { params: Promise.resolve({ id: "agent" }) };
const step = async (op: string, input: object) =>
    checkout.POST(post({ sessionId: SESSION, input }), { params: Promise.resolve({ op }) });

beforeEach(() => {
    vi.clearAllMocks();
    state.user.viewingAs = "admin";
});

describe("viewing as another account", () => {
    it("shows its agents", async () => {
        expect((await list.GET()).status).toBe(200);
        expect((await one.GET(post({}), at)).status).toBe(200);
    });

    it("makes, changes and deletes none", async () => {
        const answers = [
            await list.POST(post({})),
            await one.PATCH(post({}), at),
            await one.DELETE(post({}), at),
            await one.POST(post({ action: "pause" }), at),
            await one.POST(post({ action: "run" }), at)
        ];
        expect(answers.map((answer) => answer.status)).not.toContain(200);
        expect(answers.slice(0, 4).map((answer) => answer.status)).toEqual([403, 403, 403, 403]);
        for (const name of ["createAlwaysOn", "updateAlwaysOn", "deleteAlwaysOn"] as const)
            expect(state.service[name]).not.toHaveBeenCalled();
    });

    it("reads a session's working copy and changes none of it", async () => {
        expect((await step("status", {})).status).toBe(200);
        expect(state.look).toHaveBeenCalledOnce();
        const refused = await step("commit", { message: "x", all: true, amend: false });
        expect(JSON.stringify(await refused.json())).toContain("viewing");
        await step("delete", { paths: ["a.ts"] });
        expect(state.write).not.toHaveBeenCalled();
        state.user.viewingAs = null;
        await step("commit", { message: "x", all: true, amend: false });
        expect(state.write).toHaveBeenCalledOnce();
    });
});
