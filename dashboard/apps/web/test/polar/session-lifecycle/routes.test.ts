/**
 * The Polar routes' handlers check the Agents permission before anything else
 * and pass only the caller's own id down; the MCP tools do the same with the
 * calling session as the sender.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ read: true, manage: true }));
const mocks = vi.hoisted(() => ({
    listSessionRows: vi.fn(),
    setArchived: vi.fn(),
    sendBetweenSessions: vi.fn(),
    listChildSessions: vi.fn(),
    actOnChild: vi.fn(),
    editSessionTags: vi.fn(),
    renameTag: vi.fn(),
    deleteTag: vi.fn(),
    listTags: vi.fn(),
    firePersonalScheduleNow: vi.fn(),
    savePersonalSchedule: vi.fn(),
    createSessionWebhook: vi.fn()
}));

vi.mock("@/lib/session", () => ({
    userHasManage: async (_user: unknown, permission: string) =>
        permission === "agents.manage" ? access.manage : access.read
}));
vi.mock("@/lib/i18n/request", async () => {
    const { translatorFor } = await import("@/lib/i18n/translate");
    return {
        getTranslations: async (namespace: string) => translatorFor("en-US", namespace as never)
    };
});
vi.mock("@/lib/agents/session-lifecycle", () => ({
    listSessionRows: mocks.listSessionRows,
    setArchived: mocks.setArchived,
    sendBetweenSessions: mocks.sendBetweenSessions,
    listChildSessions: mocks.listChildSessions,
    actOnChild: mocks.actOnChild
}));
vi.mock("@/lib/agents/session-tags", () => ({
    editSessionTags: mocks.editSessionTags,
    renameTag: mocks.renameTag,
    deleteTag: mocks.deleteTag,
    listTags: mocks.listTags
}));
vi.mock("@/lib/agents/session-schedules", () => ({
    firePersonalScheduleNow: mocks.firePersonalScheduleNow,
    savePersonalSchedule: mocks.savePersonalSchedule,
    listPersonalSchedules: vi.fn(async () => []),
    setPersonalScheduleEnabled: vi.fn(),
    deletePersonalSchedule: vi.fn(),
    personalScheduleRuns: vi.fn()
}));
vi.mock("@/lib/agents/session-webhooks", () => ({
    WEBHOOKS_PER_SESSION: 5,
    createSessionWebhook: mocks.createSessionWebhook,
    listSessionWebhooks: vi.fn(),
    revokeSessionWebhook: vi.fn()
}));
vi.mock("@/lib/agents/agent-readiness", () => ({ agentChoicesFor: vi.fn(async () => []) }));

const handlers = await import("@/lib/polar/code-lifecycle");
const USER = { id: "me", isAdmin: false } as never;
const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const OTHER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

beforeEach(() => {
    access.read = true;
    access.manage = true;
    for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("the Polar lifecycle handlers", () => {
    it("refuse without the Agents permission and touch nothing", async () => {
        access.read = false;
        access.manage = false;
        expect(await handlers.codeSessionList(USER, {})).toEqual({ error: expect.any(String) });
        expect(
            await handlers.codeArchive(USER, { action: "unarchive", sessionId: ID })
        ).toMatchObject({ ok: false });
        expect(
            await handlers.codeTagEdit(USER, { action: "add", sessionId: ID, tags: ["x"] })
        ).toMatchObject({ error: expect.any(String) });
        expect(await handlers.codeSend(USER, { to: ID, text: "x" })).toMatchObject({
            error: expect.any(String)
        });
        expect(await handlers.codeScheduleAction(USER, { action: "fire", id: ID })).toMatchObject({
            error: expect.any(String)
        });
        expect(
            await handlers.codeWebhookEdit(USER, { action: "create", sessionId: ID })
        ).toMatchObject({ error: expect.any(String) });
        for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
    });

    it("let somebody who only reads archive their own, but not change tags or send", async () => {
        access.manage = false;
        mocks.setArchived.mockResolvedValue(true);
        expect(await handlers.codeArchive(USER, { action: "unarchive", sessionId: ID })).toEqual({
            ok: true
        });
        expect(mocks.setArchived).toHaveBeenCalledWith("me", ID, false);
        expect(
            await handlers.codeTagEdit(USER, { action: "add", sessionId: ID, tags: ["x"] })
        ).toMatchObject({ error: expect.any(String) });
    });

    it("pass the caller's own id down", async () => {
        mocks.editSessionTags.mockResolvedValue({ tags: ["x"] });
        await handlers.codeTagEdit(USER, { action: "add", sessionId: ID, tags: ["X"] });
        expect(mocks.editSessionTags).toHaveBeenCalledWith("me", ID, { add: ["x"] });
        mocks.renameTag.mockResolvedValue(2);
        expect(await handlers.codeTagEdit(USER, { action: "rename", from: "a", to: "b" })).toEqual({
            changed: 2
        });
        expect(mocks.renameTag).toHaveBeenCalledWith("me", "a", "b");
        mocks.sendBetweenSessions.mockResolvedValue({ outcome: "queued" });
        expect(await handlers.codeSend(USER, { from: OTHER, to: ID, text: "hi" })).toEqual({
            outcome: "queued"
        });
        expect(mocks.sendBetweenSessions).toHaveBeenCalledWith("me", OTHER, ID, "hi", true);
    });

    it("refuse what does not parse, and a body with extra fields", async () => {
        expect(await handlers.codeSessionList(USER, { view: "everything" })).toMatchObject({
            error: expect.any(String)
        });
        expect(
            await handlers.codeTagEdit(USER, { action: "add", sessionId: ID, tags: ["<x>"] })
        ).toMatchObject({ error: expect.any(String) });
        expect(await handlers.codeSend(USER, { to: ID, text: "x", as: "admin" })).toMatchObject({
            error: expect.any(String)
        });
        expect(await handlers.codeSend(USER, { to: ID, text: "" })).toMatchObject({
            error: expect.any(String)
        });
    });

    it("word every refusal from the catalog", async () => {
        mocks.editSessionTags.mockResolvedValue({ refusal: "tooMany" });
        expect(
            await handlers.codeTagEdit(USER, { action: "add", sessionId: ID, tags: ["x"] })
        ).toEqual({
            error: "A session holds at most 10 tags."
        });
        mocks.firePersonalScheduleNow.mockResolvedValue({ refusal: "busy" });
        expect(await handlers.codeScheduleAction(USER, { action: "fire", id: ID })).toEqual({
            error: "It ran moments ago. Wait a few seconds."
        });
        mocks.sendBetweenSessions.mockResolvedValue({ refusal: "queueFull" });
        expect((await handlers.codeSend(USER, { to: ID, text: "x" })).error).not.toContain(
            "sessionLifecycle"
        );
        mocks.actOnChild.mockResolvedValue({ refusal: "notLive" });
        expect(
            await handlers.codeChildAction(USER, {
                action: "interrupt",
                parentId: ID,
                childId: OTHER
            })
        ).toEqual({
            ok: false,
            error: "That session is not running."
        });
        mocks.savePersonalSchedule.mockResolvedValue({ refusal: "past" });
        expect(
            await handlers.codeScheduleSave(USER, {
                kind: "once",
                runAt: "2026-01-01T09:00",
                timezone: "UTC",
                target: "new",
                cli: "claude",
                prompt: "x"
            })
        ).toEqual({ error: "That time has already passed. Pick a later one." });
    });
});
