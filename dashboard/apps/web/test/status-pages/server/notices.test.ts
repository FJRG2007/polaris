import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    statusPage: { findFirst: vi.fn() },
    statusComponent: { findMany: vi.fn() },
    statusSubscriber: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        upsert: vi.fn(),
        deleteMany: vi.fn()
    },
    statusNotice: { findFirst: vi.fn(), updateMany: vi.fn() }
}));
const services = vi.hoisted(() => ({
    domainService: { appBaseUrl: vi.fn(async () => "https://polaris.example.com") },
    authMail: { sendAuthEmail: vi.fn(async () => ({})) },
    safeFetch: { configuredRequest: vi.fn(async () => new Response("ok")) },
    notificationsDispatch: { notify: vi.fn(async () => ({})) },
    requestContext: { clientIp: vi.fn(async () => "203.0.113.9") },
    rateLimitService: { rateLimit: vi.fn(async () => ({ ok: true, retryAfterMs: 0 })) },
    i18nRequest: { getLocale: vi.fn(async () => "en-US") }
}));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@polaris/app-host", () => ({ host: services }));

import { deliverNotices } from "../../../../status-pages/src/lib/notices";
import { subscribe } from "../../../../status-pages/src/lib/subscriptions";

const PAGE = { id: "p1", slug: "acme", title: "Acme", customDomain: null };

beforeEach(() => {
    vi.clearAllMocks();
    db.statusPage.findFirst.mockResolvedValue(PAGE);
});

describe("signing up", () => {
    const input = {
        slug: "acme",
        channel: "email" as const,
        destination: "a@example.com",
        componentIds: []
    };

    it("mails a confirm link and sends no news until it is used", async () => {
        db.statusSubscriber.findUnique.mockResolvedValue(null);
        db.statusSubscriber.upsert.mockResolvedValue({ verifiedAt: null, token: "tok" });
        await subscribe(input, "en-US");
        expect(db.statusSubscriber.upsert.mock.calls[0]![0].create.verifiedAt).toBeUndefined();
        const [message] = services.authMail.sendAuthEmail.mock.calls[0] as unknown as [
            { to: string; text: string }
        ];
        expect(message.to).toBe("a@example.com");
        expect(message.text).toContain(
            "https://polaris.example.com/status/acme/subscription/tok"
        );
    });

    it("leaves a confirmed subscription as it is", async () => {
        db.statusSubscriber.findUnique.mockResolvedValue({
            verifiedAt: new Date(),
            token: "tok"
        });
        await subscribe(input, "en-US");
        expect(db.statusSubscriber.upsert).not.toHaveBeenCalled();
    });

    it("stops at the rate limit before writing anything", async () => {
        services.rateLimitService.rateLimit.mockResolvedValueOnce({ ok: false, retryAfterMs: 1 });
        await expect(subscribe(input, "en-US")).rejects.toThrow("errors.tooMany");
        expect(db.statusSubscriber.upsert).not.toHaveBeenCalled();
    });
});

describe("delivering a notice", () => {
    const row = (id: string, channel: string, destination: string, componentIds: string[] = []) => ({
        id,
        channel,
        destination,
        componentIds,
        token: `tok-${id}`,
        locale: "en-US"
    });

    it("tells each subscriber who asked for that component, once, their own way", async () => {
        db.statusNotice.findFirst
            .mockResolvedValueOnce({
                id: "n1",
                pageId: "p1",
                kind: "incident",
                state: "investigating",
                title: "API down",
                body: "Looking into it.",
                componentIds: ["c1"],
                cursor: null,
                leaseUntil: null,
                createdAt: new Date(),
                page: { ...PAGE, published: true, components: [{ id: "c1", name: "API" }] }
            })
            .mockResolvedValueOnce(null);
        db.statusNotice.updateMany.mockResolvedValue({ count: 1 });
        db.statusSubscriber.findMany.mockResolvedValue([
            row("s1", "email", "a@example.com", ["c1"]),
            row("s2", "email", "b@example.com", ["other"]),
            row("s3", "discord", "https://discord.com/api/webhooks/1/x"),
            row("s4", "user", "user-1")
        ]);
        await deliverNotices();

        expect(services.authMail.sendAuthEmail).toHaveBeenCalledTimes(1);
        const [message] = services.authMail.sendAuthEmail.mock.calls[0] as unknown as [
            { subject: string; text: string; headers: Record<string, string> }
        ];
        expect(message.subject).toBe("[Acme] Investigating: API down");
        expect(message.text).toContain("/subscription/tok-s1");
        expect(message.headers["List-Unsubscribe"]).toBe(
            "<https://polaris.example.com/api/status-pages/unsubscribe/tok-s1>"
        );
        expect(services.safeFetch.configuredRequest).toHaveBeenCalledWith(
            "https://discord.com/api/webhooks/1/x",
            expect.anything(),
            { allowPrivate: false }
        );
        expect(services.notificationsDispatch.notify).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "user-1", event: "status-pages.update" })
        );
        expect(db.statusNotice.updateMany).toHaveBeenLastCalledWith({
            where: { id: "n1" },
            data: expect.objectContaining({ cursor: "s4", doneAt: expect.any(Date) })
        });
    });

    it("sends nothing of an unpublished page", async () => {
        db.statusNotice.findFirst
            .mockResolvedValueOnce({
                id: "n1",
                pageId: "p1",
                kind: "incident",
                state: "resolved",
                title: "t",
                body: "b",
                componentIds: [],
                cursor: null,
                leaseUntil: null,
                createdAt: new Date(),
                page: { ...PAGE, published: false, components: [] }
            })
            .mockResolvedValueOnce(null);
        db.statusNotice.updateMany.mockResolvedValue({ count: 1 });
        await deliverNotices();
        expect(db.statusSubscriber.findMany).not.toHaveBeenCalled();
        expect(services.authMail.sendAuthEmail).not.toHaveBeenCalled();
    });
});
