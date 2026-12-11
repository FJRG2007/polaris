/**
 * Sending a task through a messaging app goes only through a channel the
 * sender connected, only while they are an administrator (channels are only
 * ever connected from admin Integrations), only for a task they can read, and
 * only so often.
 *
 * The channel id comes from the browser, so it is asserted here that the
 * lookup is scoped to the sender, that a channel it does not find sends
 * nothing, and that somebody who is not an administrator - including a former
 * one whose channels are still connected - is offered and sends nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SENDER = { id: "00000000-0000-7000-8000-00000000000a", isAdmin: true };
const TASK = "00000000-0000-7000-8000-000000000001";
const CHANNEL = "00000000-0000-7000-8000-0000000000c2";

const db = vi.hoisted(() => ({
    task: { findUnique: vi.fn() },
    channel: { findFirst: vi.fn(), findMany: vi.fn() }
}));
const requireTask = vi.hoisted(() => vi.fn());
const rateLimit = vi.hoisted(() => vi.fn());
const sendThroughChannel = vi.hoisted(() => vi.fn());

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => SENDER,
    requireUser: async () => SENDER,
    sessionCan: async () => true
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
    SENDER.isAdmin = true;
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
        expect(sendThroughChannel).toHaveBeenCalledWith(CHANNEL, {
            peerId: "12345",
            text: `FYI\n\nAdd backup codes\nhttps://polaris.example/tasks/t/${TASK}`
        });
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

    it("sends nothing for somebody who is not an administrator, even through a channel they once connected", async () => {
        SENDER.isAdmin = false;
        expect(await sendTaskToConnectorAction(input)).toEqual({ error: "errors.appGone" });
        expect(db.channel.findFirst).not.toHaveBeenCalled();
        expect(rateLimit).not.toHaveBeenCalled();
        expect(sendThroughChannel).not.toHaveBeenCalled();
    });

    it("offers no apps to somebody who is not an administrator", async () => {
        SENDER.isAdmin = false;
        db.channel.findMany.mockResolvedValue([
            { id: CHANNEL, platform: "telegram", name: "Alerts bot" }
        ]);
        expect(await taskShareConnectorsAction()).toEqual({ connectors: [] });
        expect(db.channel.findMany).not.toHaveBeenCalled();
    });

    it("offers an administrator the channels they connected", async () => {
        db.channel.findMany.mockResolvedValue([
            { id: CHANNEL, platform: "telegram", name: "Alerts bot" }
        ]);
        expect(await taskShareConnectorsAction()).toEqual({
            connectors: [{ id: CHANNEL, platform: "telegram", name: "Alerts bot" }]
        });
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
