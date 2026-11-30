/**
 * A takeaway's "ready" on the guest's phone: the receipt token reaches only a
 * paid, numbered check's pickup state; a phone subscribes only while there is
 * something left to tell, a handful per order; when the order is called each
 * phone gets one push in the language it asked in, opening the receipt, and
 * is forgotten; an order not called alerts nobody; and a failing push never
 * reaches the cook's bump.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "a".repeat(32);

const db = vi.hoisted(() => ({
    order: null as null | Record<string, unknown>,
    called: [] as Record<string, unknown>[],
    subs: [] as Record<string, unknown>[],
    held: 0,
    upserts: [] as unknown[],
    deletes: [] as unknown[],
    push: vi.fn(async () => ({ sent: 1, gone: [] as string[] }))
}));

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        hospitalityOrder: {
            findUnique: vi.fn(async () => db.order),
            findMany: vi.fn(async () => db.called)
        },
        hospitalityVenue: { findMany: vi.fn(async () => [{ id: "v", name: "Bar La Giralda" }]) },
        hospitalityPickupPush: {
            deleteMany: vi.fn(async (args: unknown) => (db.deletes.push(args), { count: 0 })),
            count: vi.fn(async () => db.held),
            updateMany: vi.fn(async () => ({ count: 1 })),
            upsert: vi.fn(async (args: unknown) => (db.upserts.push(args), {})),
            findMany: vi.fn(async () => db.subs)
        }
    }
}));
vi.mock("@polaris/app-host", () => ({ host: { webPush: { pushToSubscriptions: db.push } } }));

const push = await import("@polaris-app/hospitality/src/lib/pickup-push");

const subscription = { endpoint: "https://push.example.test/abc", keys: { p256dh: "p", auth: "a" } };

beforeEach(() => {
    db.order = null;
    db.called = [];
    db.subs = [];
    db.held = 0;
    db.upserts = [];
    db.deletes = [];
    db.push.mockClear();
});

describe("pickupStatus", () => {
    it("answers a paid numbered check with its number and state", async () => {
        db.order = { pickupNo: 12, readyAt: null, collectedAt: null, status: "paid" };
        expect(await push.pickupStatus(TOKEN)).toEqual({ no: 12, state: "preparing", readyAt: null });
        db.order = { pickupNo: 12, readyAt: new Date("2026-11-29T20:00:00Z"), collectedAt: null, status: "paid" };
        expect((await push.pickupStatus(TOKEN))?.state).toBe("ready");
        db.order = { pickupNo: 12, readyAt: new Date(), collectedAt: new Date(), status: "paid" };
        expect((await push.pickupStatus(TOKEN))?.state).toBe("collected");
    });

    it("answers nothing for a table's check or one not paid", async () => {
        db.order = { pickupNo: null, readyAt: null, collectedAt: null, status: "paid" };
        expect(await push.pickupStatus(TOKEN)).toBeNull();
        db.order = { pickupNo: 3, readyAt: null, collectedAt: null, status: "open" };
        expect(await push.pickupStatus(TOKEN)).toBeNull();
    });
});

describe("subscribePickup", () => {
    it("keeps the phone with its language, after dropping day-old ones", async () => {
        db.order = { id: "o1", pickupNo: 12, collectedAt: null, status: "paid" };
        expect(await push.subscribePickup(TOKEN, subscription, "es-ES")).toBe(true);
        expect(db.deletes).toHaveLength(1);
        expect(db.upserts[0]).toMatchObject({ create: { orderId: "o1", endpoint: subscription.endpoint, locale: "es-ES" } });
    });

    it("keeps no language it does not know, and nothing for a collected order", async () => {
        db.order = { id: "o1", pickupNo: 12, collectedAt: null, status: "paid" };
        await push.subscribePickup(TOKEN, subscription, "xx-YY");
        expect(db.upserts[0]).toMatchObject({ create: { locale: "" } });
        db.order = { id: "o1", pickupNo: 12, collectedAt: new Date(), status: "paid" };
        expect(await push.subscribePickup(TOKEN, subscription, "en-US")).toBe(false);
    });

    it("adds no new phone past the cap", async () => {
        db.order = { id: "o1", pickupNo: 12, collectedAt: null, status: "paid" };
        db.held = 5;
        await push.subscribePickup(TOKEN, subscription, "en-US");
        expect(db.upserts).toHaveLength(0);
    });
});

describe("tellGuestsReady", () => {
    it("sends one push per language to the called order's phones, opening the receipt, then forgets them", async () => {
        db.subs = [
            { id: "s1", orderId: "o1", endpoint: "https://e/1", p256dh: "p", auth: "a", locale: "es-ES" },
            { id: "s2", orderId: "o1", endpoint: "https://e/2", p256dh: "p", auth: "a", locale: "en-US" }
        ];
        db.called = [{ id: "o1", pickupNo: 12, receiptToken: TOKEN, venueId: "v" }];
        await push.tellGuestsReady(["o1"]);
        expect(db.push).toHaveBeenCalledTimes(2);
        const titles = db.push.mock.calls.map((call) => (call as unknown as [unknown[], { title: string; href: string }])[1]);
        expect(titles.map((p) => p.title)).toEqual(["El pedido #12 está listo", "Order #12 is ready"]);
        expect(titles[0]!.href).toBe(`/hospitality-link/r/${TOKEN}`);
        expect(db.deletes.at(-1)).toEqual({ where: { id: { in: ["s1", "s2"] } } });
    });

    it("alerts nobody for an order the bump did not call", async () => {
        db.subs = [{ id: "s1", orderId: "o1", endpoint: "https://e/1", p256dh: "p", auth: "a", locale: "" }];
        db.called = [];
        await push.tellGuestsReady(["o1"]);
        expect(db.push).not.toHaveBeenCalled();
        expect(db.deletes.at(-1)).toEqual({ where: { id: { in: [] } } });
    });

    it("never throws when the push fails", async () => {
        db.subs = [{ id: "s1", orderId: "o1", endpoint: "https://e/1", p256dh: "p", auth: "a", locale: "" }];
        db.called = [{ id: "o1", pickupNo: 12, receiptToken: TOKEN, venueId: "v" }];
        db.push.mockRejectedValueOnce(new Error("push service down"));
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(push.tellGuestsReady(["o1"])).resolves.toBeUndefined();
        error.mockRestore();
    });
});
