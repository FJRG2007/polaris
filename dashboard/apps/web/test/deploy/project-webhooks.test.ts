/**
 * A project's own endpoints: a raw JSON one is sent signed, through the retried
 * and logged path; a chat app's is posted to as itself. Both get a whole link.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ROWS = [
    { id: "raw", projectId: "p", name: "Bot", format: "generic", events: "[]", enabled: true },
    { id: "chat", projectId: "p", name: "Team", format: "discord", events: '["deploy.failed"]', enabled: true }
].map((row) => ({ ...row, encryptedUrl: "https://hooks.example.test/x", urlNonce: "", urlKeyId: null }));

const recorded = vi.fn(async (_input: unknown) => ({ count: 1 }));
vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        projectWebhook: {
            findMany: async () => ROWS,
            findUnique: async ({ where }: { where: { id: string } }) => ROWS.find((row) => row.id === where.id) ?? null,
            updateMany: recorded
        }
    }
}));
vi.mock("@polaris/auth", () => ({}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }), getCapabilities: () => ({}) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: () => ({}),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString()
}));
vi.mock("@/lib/notifications/dispatch", () => ({ absoluteHref: async (href: string) => `https://polaris.example.test${href}` }));

const chat = vi.fn(async (_url: string, _format: string, _payload: { url: string | null }) => ({}));
vi.mock("@/lib/notifications/webhook-sender", () => ({ sendWebhook: chat, bodyFor: (_format: string, payload: unknown) => payload }));

type Sent = { status: "sent" | "pending" | "failed"; error: string | null; responseStatus: number | null };
const signed = {
    projectSubject: (id: string) => `deploy.project:${id}`,
    adoptSubjectHook: vi.fn(async (_subject: string, _hook: unknown) => null),
    sendToSubjectHook: vi.fn(async (..._args: unknown[]): Promise<Sent> => ({ status: "sent", error: null, responseStatus: 200 }))
};
vi.mock("@/lib/notifications/outbound-hooks", () => signed);

const { dispatchProjectWebhooks, sendToProjectWebhook } = await import("@/lib/deploy-project-service");

const report = (event: string) =>
    dispatchProjectWebhooks({ projectId: "p", event, title: "T", body: null, url: "/apps/deploy/p", level: "danger", data: { deploymentId: "d" }, key: `${event}:d` });

beforeEach(() => vi.clearAllMocks());

describe("a project's endpoints", () => {
    it("send a program the signed event, and what it is about", async () => {
        await report("deploy.failed");
        expect(signed.adoptSubjectHook).toHaveBeenCalledWith("deploy.project:p", expect.objectContaining({ id: "raw", enabled: true }));
        expect(signed.sendToSubjectHook).toHaveBeenCalledWith(
            "deploy.project:p",
            "raw",
            "deploy.failed",
            expect.objectContaining({ url: "https://polaris.example.test/apps/deploy/p", data: { projectId: "p", deploymentId: "d" } }),
            { key: "deploy.failed:d" }
        );
    });

    it("give a chat app a link it can open", async () => {
        await report("deploy.failed");
        expect(chat.mock.calls[0]?.[2].url).toBe("https://polaris.example.test/apps/deploy/p");
    });

    it("are only told what they asked for", async () => {
        await report("deploy.started");
        expect(signed.sendToSubjectHook).toHaveBeenCalledTimes(1);
        expect(chat).not.toHaveBeenCalled();
    });

    it("show a delivery that failed, and do not call one still being retried lost", async () => {
        const notice = { event: "x", title: "T", body: null, url: null };
        signed.sendToSubjectHook.mockResolvedValueOnce({ status: "pending", error: "http", responseStatus: 500 });
        expect(await sendToProjectWebhook("raw", notice)).toBeNull();
        expect(recorded).toHaveBeenLastCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ status: "error", lastError: "The endpoint answered HTTP 500." }) })
        );
        signed.sendToSubjectHook.mockResolvedValueOnce({ status: "failed", error: "network", responseStatus: null });
        expect(await sendToProjectWebhook("raw", notice)).toBe("failed");
    });
});
