/**
 * What a visitor of a public page can send, what a subscriber is told and how
 * often, and what an export lets out.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusPage: { findFirst: vi.fn(), findUnique: vi.fn() },
    statusSubscriber: {
        upsert: vi.fn(),
        updateMany: vi.fn(),
        count: vi.fn(),
        deleteMany: vi.fn(),
        findUnique: vi.fn()
    },
    statusMail: { createMany: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    statusIncidentUpdate: { findUnique: vi.fn() }
}));
const host = vi.hoisted(() => ({
    rateLimitService: { rateLimit: vi.fn() },
    requestContext: { clientIp: vi.fn(async () => "203.0.113.9") },
    requestBody: {
        readCappedBody: vi.fn(async (request: Request) => new Uint8Array(await request.arrayBuffer()))
    },
    i18nRequest: { getLocale: vi.fn(async () => "en-US") },
    publicMail: { available: vi.fn(), send: vi.fn() },
    publicGate: { sign: vi.fn(async () => "signed"), verify: vi.fn(async () => false) },
    domainService: { appBaseUrl: vi.fn(async () => "https://polaris.example.com") }
}));
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("@polaris/app-host", () => ({ host }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import { hashLinkPassword } from "@polaris/core/link-password";
import { csvCell } from "@polaris-app/status-pages/src/lib/export";
import { sendDueMail } from "@polaris-app/status-pages/src/lib/subscribers";
import { POST, GET } from "@polaris-app/status-pages/src/routes/api/status-page/[action]/route";

const TOKEN = "t".repeat(43);

function post(action: string, fields: Record<string, string>, query = "") {
    return POST(
        new Request(`http://polaris.local/api/status-page/${action}${query}`, {
            method: "POST",
            body: new URLSearchParams(fields)
        }),
        { params: Promise.resolve({ action }) }
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    host.rateLimitService.rateLimit.mockResolvedValue({ ok: true });
    host.publicMail.available.mockResolvedValue(true);
    host.publicMail.send.mockResolvedValue({});
    prisma.statusPage.findFirst.mockResolvedValue({ id: "p1", passwordHash: null });
    prisma.statusMail.findMany.mockResolvedValue([]);
});

describe("subscribing", () => {
    const ask = () => post("subscribe", { slug: "acme", email: " Ann@Example.com " });

    it("answers the same for a new address and a subscribed one", async () => {
        prisma.statusSubscriber.upsert.mockResolvedValue({ id: "s1", confirmedAt: null });
        const fresh = await ask();
        prisma.statusSubscriber.upsert.mockResolvedValue({ id: "s1", confirmedAt: new Date() });
        const known = await ask();

        expect(fresh.headers.get("location")).toBe("/status/acme?notice=check");
        expect(known.headers.get("location")).toBe(fresh.headers.get("location"));
        expect(prisma.statusSubscriber.upsert.mock.calls[0]![0].create.email).toBe(
            "ann@example.com"
        );
        // Only the unconfirmed one is owed a confirmation.
        expect(prisma.statusMail.createMany.mock.calls[0]![0].data).toHaveLength(1);
        expect(prisma.statusMail.createMany.mock.calls[1]![0].data).toHaveLength(0);
    });

    it("stores nothing once an address has asked too often", async () => {
        host.rateLimitService.rateLimit.mockResolvedValue({ ok: false });
        const answer = await ask();
        expect(answer.headers.get("location")).toBe("/status/acme?notice=limited");
        expect(prisma.statusSubscriber.upsert).not.toHaveBeenCalled();
    });

    it("takes no address on a protected page that is still locked", async () => {
        prisma.statusPage.findFirst.mockResolvedValue({ id: "p1", passwordHash: "hash" });
        await ask();
        expect(prisma.statusSubscriber.upsert).not.toHaveBeenCalled();
    });

    it("changes nothing when a mail scanner follows a link", async () => {
        prisma.statusSubscriber.findUnique.mockResolvedValue({ page: { slug: "acme" } });
        const answer = await GET(
            new Request(`http://polaris.local/api/status-page/unsubscribe?token=${TOKEN}`),
            { params: Promise.resolve({ action: "unsubscribe" }) }
        );
        expect(answer.headers.get("location")).toBe(`/status/acme?unsubscribe=${TOKEN}`);
        expect(prisma.statusSubscriber.deleteMany).not.toHaveBeenCalled();
    });

    it("unsubscribes on a provider's one-click post", async () => {
        const answer = await post(
            "unsubscribe",
            { "List-Unsubscribe": "One-Click" },
            `?token=${TOKEN}`
        );
        expect(answer.status).toBe(200);
        expect(prisma.statusSubscriber.deleteMany).toHaveBeenCalledWith({
            where: { token: TOKEN }
        });
    });
});

describe("the page password", () => {
    it("sets the cookie only for the right one", async () => {
        prisma.statusPage.findFirst.mockResolvedValue({
            id: "p1",
            passwordHash: await hashLinkPassword("open sesame")
        });
        const wrong = await post("unlock", { slug: "acme", password: "nope" });
        expect(wrong.headers.get("set-cookie")).toBeNull();
        expect(wrong.headers.get("location")).toBe("/status/acme?notice=wrong");

        const right = await post("unlock", { slug: "acme", password: "open sesame" });
        expect(right.headers.get("set-cookie")).toContain("polaris_status_p1=signed");
        expect(right.headers.get("set-cookie")).toContain("HttpOnly");
    });
});

describe("sending", () => {
    const due = {
        id: "m1",
        eventKey: "update:u1",
        attempts: 0,
        subscriber: {
            email: "ann@example.com",
            token: TOKEN,
            locale: "en-US",
            confirmedAt: new Date(),
            page: { slug: "acme", title: "Acme", published: true, customDomain: null }
        }
    };

    beforeEach(() => {
        prisma.statusMail.findMany.mockResolvedValue([due]);
        prisma.statusMail.updateMany.mockResolvedValue({ count: 1 });
        prisma.statusIncidentUpdate.findUnique.mockResolvedValue({
            state: "resolved",
            body: "All good.",
            incident: { title: "API down", impact: "major" }
        });
    });

    it("sends with a one-click way out and marks it done", async () => {
        const now = new Date("2026-03-10T12:00:00Z");
        await sendDueMail(now);
        expect(host.publicMail.send).toHaveBeenCalledTimes(1);
        const message = host.publicMail.send.mock.calls[0]![0];
        expect(message.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
        expect(message.headers["List-Unsubscribe"]).toBe(
            `<https://polaris.example.com/api/status-page/unsubscribe?token=${TOKEN}>`
        );
        expect(prisma.statusMail.updateMany).toHaveBeenLastCalledWith({
            where: { id: "m1" },
            data: { nextAttemptAt: null, sentAt: now }
        });
    });

    it("leaves a message another pass claimed", async () => {
        prisma.statusMail.updateMany.mockResolvedValue({ count: 0 });
        await sendDueMail();
        expect(host.publicMail.send).not.toHaveBeenCalled();
    });

    it("waits without using up tries while nothing can send", async () => {
        host.publicMail.available.mockResolvedValue(false);
        await sendDueMail();
        expect(prisma.statusMail.findMany).not.toHaveBeenCalled();
    });
});

describe("an export cell", () => {
    it("is never read as a formula", () => {
        expect(csvCell("=1+1")).toBe("'=1+1");
        expect(csvCell('a,"b"')).toBe('"a,""b"""');
    });
});
