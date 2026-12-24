/**
 * Sending a task through a messaging app goes only through the sender's own
 * connected channel, only for a task they can read, and only so often.
 *
 * The channel lookup is the whole guard against using somebody else's bot: the
 * id comes from the browser, so it is asserted here that the query is scoped to
 * the sender and that a channel it does not find sends nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SENDER = { id: "00000000-0000-7000-8000-00000000000a", isAdmin: false };
const TASK = "00000000-0000-7000-8000-000000000001";
const CHANNEL = "00000000-0000-7000-8000-0000000000c2";

const db = vi.hoisted(() => ({
    task: { findUnique: vi.fn() },
    channel: { findFirst: vi.fn(), findMany: vi.fn() }
}));
const requireTask = vi.hoisted(() => vi.fn());
const rateLimit = vi.hoisted(() => vi.fn());
const sendThroughChannel = vi.hoisted(() => vi.fn());
const sessionCan = vi.hoisted(() => vi.fn());

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => SENDER,
    requireUser: async () => SENDER,
    sessionCan
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/tasks/access", () => ({ requireTask }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit }));
vi.mock("@/lib/messaging/channel-runtime", () => ({ sendThroughChannel }));
vi.mock("@/lib/tasks/share-service", () => ({
    taskLink: async (taskId: string) => `https://polaris.example/tasks/t/${taskId}`
}));

const { sendTaskToConnectorAction, taskShareConnectorsAction } =
    await import("@/app/(app)/tasks/actions");

const input = { taskId: TASK, channelId: CHANNEL, peerId: "12345", note: "FYI" };

beforeEach(() => {
    vi.clearAllMocks();
    sessionCan.mockResolvedValue(true);
    requireTask.mockResolvedValue({ taskId: TASK });
    db.task.findUnique.mockResolvedValue({ name: "Add backup codes" });
    db.channel.findFirst.mockResolvedValue({ id: CHANNEL, platform: "telegram" });
    rateLimit.mockResolvedValue({ ok: true });
    sendThroughChannel.mockResolvedValue(undefined);
});

describe("sending a task through a messaging app", () => {
    it("sends the note, the task name and its link through the sender's own channel", async () => {
        expect(await sendTaskToConnectorAction(input)).toEqual({});
        expect(requireTask).toHaveBeenCalledWith(SENDER, TASK, "guest");
        expect(db.channel.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    id: CHANNEL,
                    ownerId: SENDER.id,
                    status: "connected"
                })
            })
        );
        expect(sendThroughChannel).toHaveBeenCalledWith(
            CHANNEL,
            {
                peerId: "12345",
                text: `FYI\n\nAdd backup codes\nhttps://polaris.example/tasks/t/${TASK}`
            },
            null
        );
    });

    it("sends nothing through a channel that is not the sender's", async () => {
        db.channel.findFirst.mockResolvedValue(null);
        expect(await sendTaskToConnectorAction(input)).toEqual({ error: "errors.appGone" });
        expect(sendThroughChannel).not.toHaveBeenCalled();
    });

    it("sends nothing for a task the sender cannot read", async () => {
        requireTask.mockRejectedValue(new Error("You do not have access to this task"));
        expect(await sendTaskToConnectorAction(input)).toEqual({
            error: "You do not have access to this task"
        });
        expect(db.channel.findFirst).not.toHaveBeenCalled();
        expect(sendThroughChannel).not.toHaveBeenCalled();
    });

    it("stops a sender who is over the limit", async () => {
        rateLimit.mockResolvedValue({ ok: false });
        expect(await sendTaskToConnectorAction(input)).toEqual({
            error: "errors.sendingTooFast"
        });
        expect(rateLimit).toHaveBeenCalledWith(
            `tasks.share.connector:${SENDER.id}`,
            expect.any(Number),
            expect.any(Number)
        );
        expect(sendThroughChannel).not.toHaveBeenCalled();
    });

    it("refuses a malformed request before looking anything up", async () => {
        const answer = await sendTaskToConnectorAction({ ...input, channelId: "not-an-id" });
        expect(answer.error).toBeTruthy();
        expect(requireTask).not.toHaveBeenCalled();
        expect(sendThroughChannel).not.toHaveBeenCalled();
    });

    it("keeps an adapter's own error text out of the answer", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        sendThroughChannel.mockRejectedValue(new Error("token abc at /srv/internal failed"));
        expect(await sendTaskToConnectorAction(input)).toEqual({
            error: "errors.sendThroughApp"
        });
        logged.mockRestore();
    });

    it("sends nothing for somebody who may no longer reply in the Inbox", async () => {
        sessionCan.mockResolvedValue(false);
        expect(await sendTaskToConnectorAction(input)).toEqual({ error: "errors.appGone" });
        expect(sessionCan).toHaveBeenCalledWith(SENDER, "inbox.manage");
        expect(db.channel.findFirst).not.toHaveBeenCalled();
        expect(sendThroughChannel).not.toHaveBeenCalled();
    });

    it("lists no apps for somebody who may no longer reply in the Inbox", async () => {
        sessionCan.mockResolvedValue(false);
        expect(await taskShareConnectorsAction()).toEqual({ connectors: [] });
        expect(db.channel.findMany).not.toHaveBeenCalled();
    });

    it("lists only the sender's own connected apps", async () => {
        db.channel.findMany.mockResolvedValue([]);
        expect(await taskShareConnectorsAction()).toEqual({ connectors: [] });
        expect(db.channel.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ ownerId: SENDER.id, status: "connected" })
            })
        );
    });
});
