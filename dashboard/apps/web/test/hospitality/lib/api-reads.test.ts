/**
 * The REST API's own reads against a small in-memory table: orders and
 * bookings come oldest change first, a page at a time, and following the
 * cursor reads every row exactly once - two rows changed at the same instant
 * included - while a row changed after it was read comes round again at the
 * end instead of being skipped. Filters keep to the venue asked for, and an
 * open check has no total yet.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderQuery } from "@polaris-app/hospitality/src/lib/api-reads";

type Row = Record<string, unknown>;

const V1 = "0196f1d2-0000-7000-8000-00000000aa01";
const V2 = "0196f1d2-0000-7000-8000-00000000aa02";

const state = vi.hoisted(() => {
    const tables: Record<string, Row[]> = { orders: [], reservations: [] };

    function test(value: unknown, cond: unknown): boolean {
        if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
        if (cond && typeof cond === "object") {
            const c = cond as Record<string, unknown>;
            const v = value instanceof Date ? value.getTime() : (value as number | string);
            const at = (x: unknown) => (x instanceof Date ? x.getTime() : (x as number | string));
            if ("in" in c) return (c.in as unknown[]).includes(value);
            return (c.gt === undefined || v > at(c.gt)) && (c.gte === undefined || v >= at(c.gte)) && (c.lt === undefined || v < at(c.lt));
        }
        return value === cond;
    }
    function matches(row: Row, where: Row | undefined): boolean {
        if (!where) return true;
        return Object.entries(where).every(([key, cond]) => {
            if (key === "AND") return (cond as Row[]).every((w) => matches(row, w));
            if (key === "OR") return (cond as Row[]).some((w) => matches(row, w));
            return test(row[key], cond);
        });
    }
    function findMany(name: string) {
        return vi.fn(async (args: { where?: Row; orderBy?: Array<Record<string, "asc" | "desc">>; take?: number }) => {
            const rows = tables[name]!.filter((r) => matches(r, args.where));
            const keys = (args.orderBy ?? []).map((o) => Object.keys(o)[0]!);
            rows.sort((a, b) => {
                for (const k of keys) {
                    const x = a[k] instanceof Date ? (a[k] as Date).getTime() : String(a[k]);
                    const y = b[k] instanceof Date ? (b[k] as Date).getTime() : String(b[k]);
                    if (x < y) return -1;
                    if (x > y) return 1;
                }
                return 0;
            });
            return rows.slice(0, args.take ?? rows.length);
        });
    }
    return { tables, findMany };
});

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        hospitalityOrder: { findMany: state.findMany("orders") },
        hospitalityReservation: { findMany: state.findMany("reservations") }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/orders", () => ({ lineView: (l: Row) => l, readDiscount: () => null, openOrder: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
// Every venue in these tables is on the caller's shelf; the shelf itself is tested on its own.
vi.mock("@polaris-app/hospitality/src/lib/shelf", () => ({
    venueFilter: async (venueId: string | null) => (venueId ? { venueId } : {}),
    shelfForUser: async () => null,
    venueShelfWhere: () => ({})
}));

const reads = await import("@polaris-app/hospitality/src/lib/api-reads");
const stand = await import("@polaris-app/hospitality/src/lib/reservations");
const { decodeCursor, timeCursor } = await import("@polaris-app/hospitality/src/model/api");

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 12, minute));
const id = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;

function order(n: number, minute: number, over: Row = {}): Row {
    return { id: id(n), venueId: V1, status: "paid", channel: "", tableId: null, label: "", covers: 2, waiterName: "Ana", ticketNo: `T${n}`, total: 1000 + n, customerId: null, openedAt: at(minute), closedAt: at(minute), updatedAt: at(minute), ...over };
}

async function allPages(take: number, query: Partial<OrderQuery> = {}): Promise<string[]> {
    const seen: string[] = [];
    let after: OrderQuery["after"] = null;
    for (let i = 0; i < 20; i++) {
        const page = await reads.readOrderPage({ venueId: null, status: null, from: null, to: null, userId: "u1", updatedSince: null, take, after, ...query });
        seen.push(...page.data.map((o) => o.id));
        if (!page.nextCursor) return seen;
        after = decodeCursor(page.nextCursor, timeCursor);
    }
    throw new Error("no last page");
}

beforeEach(() => {
    state.tables.orders = [];
    state.tables.reservations = [];
});

describe("orders, a page at a time", () => {
    it("reads every order once, oldest change first, ties included", async () => {
        state.tables.orders = [order(3, 5), order(1, 1), order(2, 1), order(4, 1), order(5, 9)];
        expect(await allPages(2)).toEqual([id(1), id(2), id(4), id(3), id(5)]);
        expect(await allPages(10)).toHaveLength(5);
    });

    it("brings an order changed after it was read round again at the end", async () => {
        state.tables.orders = [order(1, 1), order(2, 2), order(3, 3)];
        const first = await reads.readOrderPage({ venueId: null, status: null, from: null, to: null, userId: "u1", updatedSince: null, take: 2, after: null });
        expect(first.data.map((o) => o.id)).toEqual([id(1), id(2)]);
        state.tables.orders[0] = order(1, 30, { status: "void" });
        const rest = await reads.readOrderPage({ venueId: null, status: null, from: null, to: null, userId: "u1", updatedSince: null, take: 2, after: decodeCursor(first.nextCursor ?? "", timeCursor) });
        expect(rest.data.map((o) => [o.id, o.status])).toEqual([
            [id(3), "paid"],
            [id(1), "void"]
        ]);
    });

    it("keeps to the venue, status and times asked for", async () => {
        state.tables.orders = [order(1, 1), order(2, 2, { venueId: V2 }), order(3, 3, { status: "open" }), order(4, 40)];
        expect(await allPages(10, { venueId: V2 })).toEqual([id(2)]);
        expect(await allPages(10, { status: "open" })).toEqual([id(3)]);
        expect(await allPages(10, { updatedSince: at(3).toISOString() })).toEqual([id(3), id(4)]);
        expect(await allPages(10, { from: at(2).toISOString(), to: at(4).toISOString() })).toEqual([id(2), id(3)]);
    });

    it("gives a closed check its stored total and an open one none", async () => {
        state.tables.orders = [order(1, 1), order(2, 2, { status: "open", closedAt: null })];
        const page = await reads.readOrderPage({ venueId: null, status: null, from: null, to: null, userId: "u1", updatedSince: null, take: 10, after: null });
        expect(page.data.map((o) => o.total)).toEqual([1001, null]);
        expect(page.data[0]).toMatchObject({ channel: "takeaway", updatedAt: at(1).toISOString() });
    });
});

describe("bookings, a page at a time", () => {
    const party = (n: number, minute: number, over: Row = {}): Row => ({
        id: id(n),
        venueId: V1,
        kind: "booking",
        status: "booked",
        name: `P${n}`,
        phone: "",
        partySize: 2,
        note: "",
        at: at(minute + 600),
        tableId: null,
        quotedMinutes: null,
        createdAt: at(minute),
        seatedAt: null,
        orderId: null,
        updatedAt: at(minute),
        ...over
    });

    it("reads every booking once, oldest change first, within the venue", async () => {
        state.tables.reservations = [party(2, 1), party(1, 1), party(3, 2), party(4, 0, { venueId: V2 })];
        const seen: string[] = [];
        let after: { t: string; i: string } | null = null;
        for (;;) {
            const page = await stand.readReservationPage({ venueId: V1, status: null, from: null, to: null, userId: "u1", updatedSince: null, take: 1, after });
            seen.push(...page.reservations.map((r) => r.id));
            const last = page.reservations[page.reservations.length - 1];
            if (!page.more || !last) break;
            after = { t: last.updatedAt, i: last.id };
        }
        expect(seen).toEqual([id(1), id(2), id(3)]);
    });

    it("bounds bookings by their time", async () => {
        state.tables.reservations = [party(1, 1), party(2, 50)];
        const page = await stand.readReservationPage({ venueId: null, status: "booked", from: at(640).toISOString(), to: null, userId: "u1", updatedSince: null, take: 10, after: null });
        expect(page.reservations.map((r) => r.id)).toEqual([id(2)]);
    });
});
