/**
 * The pass: a check's lines from every station on one card, a check whose
 * every line is ready first, its table's name (or label, or pickup number);
 * "Served" moves only ready lines (a second press changes nothing and writes
 * no audit row), undo moves only served ones back, and a device of another
 * venue is refused before anything moves. Station messages are stored once
 * per id, never to the place they came from, and "Got it" lands once.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000d1";
const OTHER = "0196f1d2-0000-7000-8000-0000000000d2";

const db = vi.hoisted(() => ({
    lines: [] as Record<string, unknown>[],
    owners: [] as Record<string, unknown>[],
    matches: 1,
    updates: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
    messages: new Map<string, Record<string, unknown>>(),
    audit: vi.fn(async () => undefined),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const line = {
        findMany: vi.fn(async (args: { select?: { order?: { select?: { venueId?: boolean } } } }) => (args.select?.order?.select?.venueId ? db.owners : db.lines)),
        updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            db.updates.push(args);
            return { count: db.matches };
        })
    };
    const message = {
        createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
            const fresh = data.filter((m) => !db.messages.has(m.id as string));
            for (const m of fresh) db.messages.set(m.id as string, { ...m, ackAt: null });
            return { count: fresh.length };
        }),
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.messages.get(where.id) ?? null),
        updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const row = db.messages.get(where.id);
            if (!row || row.ackAt) return { count: 0 };
            Object.assign(row, data);
            return { count: 1 };
        })
    };
    const tx = { hospitalityOrderLine: line };
    return {
        Prisma: {},
        prisma: {
            hospitalityOrderLine: line,
            hospitalityTable: { findMany: vi.fn(async () => [{ id: "t1", name: "Mesa 4" }]) },
            hospitalityStationMessage: message,
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));

const pass = await import("@polaris-app/hospitality/src/lib/kitchen-pass");
const messages = await import("@polaris-app/hospitality/src/lib/kitchen-messages");

const waiter = { id: "u", name: "Ana" };
const device = { id: "d", name: "Pase", device: true, venueId: OTHER, role: "kds" as const };

const row = (id: string, orderId: string, status: string, sentAt: string, order: Record<string, unknown>) => ({
    id, orderId, name: `Dish ${id}`, quantity: 1, modifiers: [{ name: "Sin cebolla" }], note: "", course: 0, seat: 0, station: id.startsWith("b") ? "bar" : "kitchen",
    status, sentAt: new Date(sentAt), readyAt: status === "ready" ? new Date(sentAt) : null, createdAt: new Date(sentAt),
    order: { tableId: null, label: "", waiterName: "Ana", pickupNo: null, allergies: [], ...order }
});

beforeEach(() => {
    db.lines = [];
    db.owners = [{ orderId: "o1", order: { venueId: VENUE } }];
    db.matches = 1;
    db.updates = [];
    db.messages.clear();
    db.audit.mockClear();
    db.publish.mockClear();
});

describe("readPass", () => {
    it("puts every station's lines on one card per check, a complete check first", async () => {
        db.lines = [
            row("k1", "o1", "sent", "2026-11-29T20:00:00Z", { tableId: "t1" }),
            row("b1", "o1", "ready", "2026-11-29T20:01:00Z", { tableId: "t1" }),
            row("k2", "o2", "ready", "2026-11-29T20:05:00Z", { label: "Para llevar", pickupNo: 12 })
        ];
        const tickets = await pass.readPass(VENUE);
        expect(tickets.map((t) => [t.orderId, t.table, t.pickupNo])).toEqual([
            ["o2", "Para llevar", 12],
            ["o1", "Mesa 4", null]
        ]);
        expect(tickets[1]!.lines.map((l) => [l.id, l.station, l.status])).toEqual([
            ["k1", "kitchen", "sent"],
            ["b1", "bar", "ready"]
        ]);
        expect(tickets[1]!.lines[0]!.modifiers).toEqual(["Sin cebolla"]);
    });
});

describe("serveLines", () => {
    it("moves only ready lines to served, and writes the audit once", async () => {
        await pass.serveLines(["k1"], true, waiter);
        expect(db.updates[0]!.where).toMatchObject({ status: "ready", order: { venueId: VENUE } });
        expect(db.updates[0]!.data).toMatchObject({ status: "served" });
        expect(db.audit).toHaveBeenCalledTimes(1);
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ venueId: VENUE, topic: "kitchen" }));
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ venueId: VENUE, topic: "orders" }));
    });

    it("changes nothing and tells nobody on a second press", async () => {
        db.matches = 0;
        await pass.serveLines(["k1"], true, waiter);
        expect(db.audit).not.toHaveBeenCalled();
        expect(db.publish).not.toHaveBeenCalled();
    });

    it("puts served lines back on the pass on undo", async () => {
        await pass.serveLines(["k1"], false, waiter);
        expect(db.updates[0]!.where).toMatchObject({ status: "served" });
        expect(db.updates[0]!.data).toEqual({ status: "ready", servedAt: null });
    });

    it("refuses a device of another venue before anything moves", async () => {
        await expect(pass.serveLines(["k1"], true, device)).rejects.toMatchObject({ key: "orders.gone" });
        expect(db.updates).toHaveLength(0);
    });
});

describe("station messages", () => {
    const input = { id: "0196f1d2-0000-7000-8000-0000000000aa", venueId: VENUE, to: "kitchen" as const, from: "floor" as const, body: "Marcha la 5" };

    it("stores a message once however often it is sent, under the sender's name", async () => {
        await messages.sendMessage(VENUE, input, waiter);
        await messages.sendMessage(VENUE, input, waiter);
        expect(db.messages.size).toBe(1);
        expect(db.messages.get(input.id)).toMatchObject({ toStation: "kitchen", fromStation: "floor", fromName: "Ana", venueId: VENUE });
        expect(db.publish).toHaveBeenCalledTimes(1);
    });

    it("refuses a message to the place it is sent from, and a device of another venue", async () => {
        await expect(messages.sendMessage(VENUE, { ...input, to: "floor" }, waiter)).rejects.toMatchObject({ key: "messages.samePlace" });
        await expect(messages.sendMessage(VENUE, input, device)).rejects.toMatchObject({ key: "orders.gone" });
        expect(db.messages.size).toBe(0);
    });

    it("takes 'Got it' once and keeps who took it", async () => {
        await messages.sendMessage(VENUE, input, waiter);
        db.publish.mockClear();
        await messages.ackMessage(input.id, { id: "c", name: "Paco" });
        await messages.ackMessage(input.id, { id: "c2", name: "Lola" });
        expect(db.messages.get(input.id)).toMatchObject({ ackByName: "Paco" });
        expect(db.publish).toHaveBeenCalledTimes(1);
        await expect(messages.ackMessage("0196f1d2-0000-7000-8000-0000000000ff", waiter)).rejects.toMatchObject({ key: "messages.gone" });
    });
});
