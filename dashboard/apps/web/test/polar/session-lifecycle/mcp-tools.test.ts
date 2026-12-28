/** The lifecycle's MCP tools act as their caller, and a session's token sends as that session. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    sendBetweenSessions: vi.fn(),
    findAddressee: vi.fn(),
    listSessions: vi.fn(),
    listChildSessions: vi.fn(),
    actOnChild: vi.fn(),
    setArchived: vi.fn(),
    editSessionTags: vi.fn(),
    firePersonalScheduleNow: vi.fn()
}));

vi.mock("@/lib/agents/session-lifecycle", () => ({
    sendBetweenSessions: mocks.sendBetweenSessions,
    findAddressee: mocks.findAddressee,
    listChildSessions: mocks.listChildSessions,
    actOnChild: mocks.actOnChild,
    setArchived: mocks.setArchived
}));
vi.mock("@/lib/agents/session-service", () => ({ listSessions: mocks.listSessions }));
vi.mock("@/lib/agents/session-runtime", () => ({}));
vi.mock("@/lib/agents/session-api", () => ({}));
vi.mock("@/lib/agents/session-tags", () => ({ editSessionTags: mocks.editSessionTags }));
vi.mock("@/lib/agents/session-schedules", () => ({
    firePersonalScheduleNow: mocks.firePersonalScheduleNow,
    listPersonalSchedules: vi.fn(async () => []),
    savePersonalSchedule: vi.fn(),
    setPersonalScheduleEnabled: vi.fn(),
    deletePersonalSchedule: vi.fn()
}));

const { SESSION_LIFECYCLE_TOOLS } = await import("@/lib/mcp/tools/session-lifecycle");
const { McpRefusal } = await import("@/lib/mcp/protocol");
const { SESSION_TOOLS } = await import("@/lib/mcp/tools/sessions");

const tool = (name: string) => {
    const found = SESSION_LIFECYCLE_TOOLS.find((entry) => entry.name === name);
    if (!found) throw new Error(name);
    return found as unknown as { run: (input: unknown, caller: unknown) => Promise<{ text: string }>; input: { parse: (v: unknown) => unknown }; scope: string };
};
const SESSION_CALLER = { userId: "me", isAdmin: false, scopes: ["agents.manage", "agents.read"], sessionId: "s-calling" };
const KEY_CALLER = { userId: "me", isAdmin: false, scopes: ["agents.manage"], keyId: "k" };
const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("the session lifecycle tools", () => {
    it("send from the calling session, as its person", async () => {
        mocks.sendBetweenSessions.mockResolvedValue({ outcome: "queued" });
        const send = tool("agent_session_send_message");
        const answer = await send.run(send.input.parse({ sessionId: ID, text: "status?" }), SESSION_CALLER);
        expect(mocks.sendBetweenSessions).toHaveBeenCalledWith("me", "s-calling", ID, "status?");
        expect(answer.text).toContain("Queued");
    });

    it("send from the person when a key calls", async () => {
        mocks.sendBetweenSessions.mockResolvedValue({ outcome: "sent" });
        const send = tool("agent_session_send_message");
        await send.run(send.input.parse({ sessionId: ID, text: "x" }), KEY_CALLER);
        expect(mocks.sendBetweenSessions).toHaveBeenCalledWith("me", null, ID, "x");
    });

    it("turn a refusal into a sentence for the model", async () => {
        mocks.sendBetweenSessions.mockResolvedValue({ refusal: "self" });
        const send = tool("agent_session_send_message");
        await expect(send.run(send.input.parse({ sessionId: ID, text: "x" }), SESSION_CALLER)).rejects.toBeInstanceOf(McpRefusal);
    });

    it("list and act on the calling session's own children by default", async () => {
        mocks.listChildSessions.mockResolvedValue([]);
        const children = tool("agent_session_children");
        await children.run(children.input.parse({}), SESSION_CALLER);
        expect(mocks.listChildSessions).toHaveBeenCalledWith("me", "s-calling", expect.any(Function));
        await expect(children.run(children.input.parse({}), KEY_CALLER)).rejects.toBeInstanceOf(McpRefusal);
        mocks.actOnChild.mockResolvedValue({ ok: true });
        const act = tool("agent_session_child_action");
        await act.run(act.input.parse({ childId: ID, action: "interrupt" }), SESSION_CALLER);
        expect(mocks.actOnChild).toHaveBeenCalledWith("me", "s-calling", ID, "interrupt");
    });

    it("need the right scopes, and offer no way to mint a webhook secret", () => {
        for (const entry of SESSION_LIFECYCLE_TOOLS) expect(["agents.read", "agents.manage"]).toContain(entry.scope);
        expect(SESSION_LIFECYCLE_TOOLS.some((entry) => /webhook/.test(entry.name))).toBe(false);
    });

    it("run a scheduled task now as the caller", async () => {
        mocks.firePersonalScheduleNow.mockResolvedValue({ status: "started" });
        const action = tool("agent_scheduled_task_action");
        expect((await action.run(action.input.parse({ id: ID, action: "run_now" }), KEY_CALLER)).text).toContain("started");
        expect(mocks.firePersonalScheduleNow).toHaveBeenCalledWith("me", ID);
    });
});

describe("messaging another agent", () => {
    it("takes a title, looked up as the calling person and session", async () => {
        mocks.findAddressee.mockResolvedValue({ id: ID });
        mocks.sendBetweenSessions.mockResolvedValue({ outcome: "sent" });
        const send = tool("agent_session_send_message");
        await send.run(send.input.parse({ sessionId: "Api", text: "x" }), SESSION_CALLER);
        expect(mocks.findAddressee).toHaveBeenCalledWith("me", "s-calling", "Api");
        expect(mocks.sendBetweenSessions).toHaveBeenCalledWith("me", "s-calling", ID, "x");
    });

    it.each(["self", "notFound", "ambiguous"])("sends nothing for a title that is %s", async (refusal) => {
        mocks.findAddressee.mockResolvedValue({ refusal, ids: [ID] });
        const send = tool("agent_session_send_message");
        await expect(
            send.run(send.input.parse({ sessionId: "Api", text: "x" }), SESSION_CALLER)
        ).rejects.toBeInstanceOf(McpRefusal);
        expect(mocks.sendBetweenSessions).not.toHaveBeenCalled();
    });

    it("bounds the size of a message", () => {
        const send = tool("agent_session_send_message");
        expect(() => send.input.parse({ sessionId: ID, text: "x".repeat(20_001) })).toThrow();
    });

    it("lists only what it may message, without itself", async () => {
        const session = (id: string) => ({ id, title: id, state: "idle", repoFullName: "o/r" });
        mocks.listSessions.mockResolvedValue([session("s-calling"), session("s-other")]);
        const list = SESSION_TOOLS.find((entry) => entry.name === "agent_sessions_list")!;
        const answer = await list.run(
            list.input.parse({ addressable: true }) as never,
            SESSION_CALLER as never
        );
        expect(mocks.listSessions).toHaveBeenCalledWith("me", { live: true, mine: true });
        expect(answer.structured).toMatchObject({ sessions: [{ id: "s-other", self: false }] });
        expect((answer.structured as { sessions: unknown[] }).sessions).toHaveLength(1);
    });
});
