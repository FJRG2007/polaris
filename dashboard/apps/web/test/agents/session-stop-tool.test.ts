/** agent_session_stop ends a session the way Stop does, once. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    getSession: vi.fn(),
    stopSession: vi.fn(),
    cancelQueued: vi.fn(),
    sweepSessionQueue: vi.fn()
}));

vi.mock("@/lib/agents/session-service", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/agents/session-runtime", () => ({ stopSession: mocks.stopSession }));
vi.mock("@/lib/agents/session-queue", () => ({
    cancelQueued: mocks.cancelQueued,
    sweepSessionQueue: mocks.sweepSessionQueue
}));
vi.mock("@/lib/agents/session-api", () => ({}));

const { SESSION_TOOLS } = await import("@/lib/mcp/tools/sessions");
const { McpRefusal } = await import("@/lib/mcp/protocol");

const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const stop = SESSION_TOOLS.find((entry) => entry.name === "agent_session_stop") as unknown as {
    run: (input: unknown, caller: unknown) => Promise<{ text: string }>;
    input: { safeParse: (value: unknown) => { success: boolean } };
    scope: string;
    readOnly: boolean;
};
const CALLER = { userId: "me", isAdmin: false, scopes: ["agents.manage"] };
const run = (caller: object = CALLER) => stop.run({ sessionId: ID }, caller);

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.sweepSessionQueue.mockResolvedValue(0);
    mocks.cancelQueued.mockResolvedValue(false);
    mocks.getSession.mockResolvedValue({ id: ID, state: "starting" });
});

describe("agent_session_stop", () => {
    it("is a write under the same permission as the button, with a typed id", () => {
        expect(stop).toMatchObject({ scope: "agents.manage", readOnly: false });
        expect(stop.input.safeParse({ sessionId: "nope" }).success).toBe(false);
    });

    it("stops a stuck session as the calling person", async () => {
        expect((await run()).text).toBe("Stopped.");
        expect(mocks.getSession).toHaveBeenCalledWith(ID, "me");
        expect(mocks.stopSession).toHaveBeenCalledWith(ID);
        expect(mocks.sweepSessionQueue).toHaveBeenCalled();
    });

    it("cancels a queued one without touching a machine", async () => {
        mocks.cancelQueued.mockResolvedValue(true);
        await run();
        expect(mocks.stopSession).not.toHaveBeenCalled();
    });

    it.each(["stopped", "failed"])("is fine on a %s session", async (state) => {
        mocks.getSession.mockResolvedValue({ id: ID, state });
        expect((await run()).text).toBe("Already stopped.");
        expect(mocks.stopSession).not.toHaveBeenCalled();
    });

    it("refuses a session out of reach, and the calling one", async () => {
        mocks.getSession.mockResolvedValueOnce(null);
        await expect(run()).rejects.toBeInstanceOf(McpRefusal);
        await expect(run({ ...CALLER, sessionId: ID })).rejects.toBeInstanceOf(McpRefusal);
        expect(mocks.stopSession).not.toHaveBeenCalled();
    });
});
