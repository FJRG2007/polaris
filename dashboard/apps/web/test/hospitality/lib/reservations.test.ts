/**
 * The host stand on the server: a save is idempotent by the screen's id (the
 * same values again write nothing), a closed party is not edited, a status
 * change moves only an open party and its undo only a closed one, and seating
 * opens the check with the party's size, refuses a table someone else took,
 * and answers a retry with the same check.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ID = "0196f1d2-0000-7000-8000-0000000000a1";
const VENUE = "0196f1d2-0000-7000-8000-0000000000d1";
const TABLE = "0196f1d2-0000-7000-8000-0000000000e1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({
    row: null as null | Record<string, unknown>,
    table: true,
    updated: 1,
    voided: [] as string[],
    updates: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
    created: [] as Record<string, unknown>[],
    audit: vi.fn(async () => undefined),
    publish: vi.fn(),
    openOrder: vi.fn(async (input: { id: string }) => input.id)
}));

vi.mock("@polaris/db", () => {
    const reservation = {
        createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
            if (db.row) return { count: 0 };
            db.row = { ...data[0], createdAt: new Date(), seatedAt: null, orderId: null };
            db.created.push(data[0]!);
            return { count: 1 };
        }),
        findUnique: vi.fn(async () => db.row),
        updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            db.updates.push(args);
            return { count: db.updated };
        })
    };
    const client = {
        hospitalityReservation: reservation,
        hospitalityOrder: { updateMany: vi.fn(async ({ where }: { where: { id: string } }) => (db.voided.push(where.id), { count: 1 })) },
        hospitalityTable: { findFirst: vi.fn(async () => (db.table ? { id: TABLE } : null)) }
    };
    return { Prisma: {}, prisma: { ...client, $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client)) } };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/orders", () => ({ openOrder: db.openOrder }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const stand = await import("@polaris-app/hospitality/src/lib/reservations");
const { reservationInput } = await import("@polaris-app/hospitality/src/model/reservations");

const host = { id: "u", name: "Ana" };
const booking = () => reservationInput.parse({ id: ID, venueId: VENUE, kind: "booking", name: "luis", partySize: 4, at: "2029-01-13T20:00:00.000Z", tableId: TABLE });

beforeEach(() => {
    db.row = null;
    db.table = true;
    db.updated = 1;
    db.updates = [];
    db.voided = [];
    db.created = [];
    db.audit.mockClear();
    db.publish.mockClear();
    db.openOrder.mockClear();
    db.openOrder.mockImplementation(async (input: { id: string }) => input.id);
});

describe("saveReservation", () => {
    it("writes a new party once, booked, and a replay with the same values writes nothing", async () => {
        await stand.saveReservation(booking(), host);
        expect(db.created).toHaveLength(1);
        expect(db.created[0]).toMatchObject({ status: "booked", name: "Luis", partySize: 4, byName: "Ana" });
        expect(db.audit).toHaveBeenCalledTimes(1);
        await stand.saveReservation(booking(), host);
        expect(db.created).toHaveLength(1);
        expect(db.updates).toHaveLength(0);
        expect(db.audit).toHaveBeenCalledTimes(1);
        expect(db.publish).toHaveBeenCalledTimes(1);
    });

    it("saves a change to a party still to come", async () => {
        await stand.saveReservation(booking(), host);
        await stand.saveReservation({ ...booking(), partySize: 6 }, host);
        expect(db.updates[0]?.data).toMatchObject({ partySize: 6 });
        expect(db.audit).toHaveBeenLastCalledWith(expect.anything(), host, expect.objectContaining({ kind: "reservation.edit" }));
    });

    it("does not edit a party already seated, and refuses a table of another venue", async () => {
        await stand.saveReservation(booking(), host);
        db.row = { ...db.row, status: "seated" };
        await expect(stand.saveReservation({ ...booking(), partySize: 6 }, host)).rejects.toMatchObject({ key: "reservations.closed" });
        db.table = false;
        await expect(stand.saveReservation(booking(), host)).rejects.toMatchObject({ key: "orders.tableGone" });
    });

    it("keeps a linked device to its own venue", async () => {
        await expect(stand.saveReservation(booking(), { id: "d", name: "Door", device: true, venueId: "other" })).rejects.toMatchObject({ key: "orders.gone" });
    });
});

describe("setReservationStatus", () => {
    beforeEach(() => {
        db.row = { id: ID, venueId: VENUE, kind: "booking", status: "booked", partySize: 4, tableId: TABLE, orderId: null };
    });

    it("cancels only an open party, and the undo only a closed one", async () => {
        await stand.setReservationStatus({ id: ID, status: "cancelled" }, host);
        expect(db.updates[0]).toEqual({ where: { id: ID, status: { in: ["booked", "waiting"] } }, data: { status: "cancelled" } });
        db.row = { ...db.row, status: "cancelled" };
        await stand.setReservationStatus({ id: ID, status: "booked" }, host);
        expect(db.updates[1]).toEqual({ where: { id: ID, status: { in: ["cancelled", "noshow"] } }, data: { status: "booked" } });
    });

    it("a second tap is a no-op, a booking does not go to the waitlist, a seated party stays seated", async () => {
        db.row = { ...db.row, status: "noshow" };
        await stand.setReservationStatus({ id: ID, status: "noshow" }, host);
        expect(db.updates).toHaveLength(0);
        await expect(stand.setReservationStatus({ id: ID, status: "waiting" }, host)).rejects.toMatchObject({ key: "reservations.wrongStatus" });
        db.row = { ...db.row, status: "seated" };
        await expect(stand.setReservationStatus({ id: ID, status: "cancelled" }, host)).rejects.toMatchObject({ key: "reservations.closed" });
    });

    it("writes no audit row when the conditional update matched nothing", async () => {
        db.updated = 0;
        await stand.setReservationStatus({ id: ID, status: "cancelled" }, host);
        expect(db.audit).not.toHaveBeenCalled();
        expect(db.publish).not.toHaveBeenCalled();
    });
});

describe("seatReservation", () => {
    beforeEach(() => {
        db.row = { id: ID, venueId: VENUE, kind: "waitlist", status: "waiting", partySize: 3, tableId: null, orderId: null };
    });

    it("opens the table's check with the party's size and marks the party seated", async () => {
        expect(await stand.seatReservation({ id: ID, tableId: TABLE, orderId: ORDER }, host)).toEqual({ orderId: ORDER });
        expect(db.openOrder).toHaveBeenCalledWith({ id: ORDER, venueId: VENUE, tableId: TABLE, label: "", covers: 3, takeaway: false }, host);
        expect(db.updates[0]?.data).toMatchObject({ status: "seated", tableId: TABLE, orderId: ORDER });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), host, expect.objectContaining({ kind: "reservation.seated", orderId: ORDER }));
    });

    it("refuses a table someone else sat at, marking nothing", async () => {
        db.openOrder.mockImplementation(async () => "0196f1d2-0000-7000-8000-0000000000c9");
        await expect(stand.seatReservation({ id: ID, tableId: TABLE, orderId: ORDER }, host)).rejects.toMatchObject({ key: "reservations.tableBusy" });
        expect(db.updates).toHaveLength(0);
    });

    it("closes the check it just opened when another stand seated the party first", async () => {
        db.updated = 0;
        await expect(stand.seatReservation({ id: ID, tableId: TABLE, orderId: ORDER }, host)).rejects.toMatchObject({ key: "reservations.closed" });
        expect(db.voided).toEqual([ORDER]);
    });

    it("answers a retry with the same check and refuses a closed party", async () => {
        db.row = { ...db.row, status: "seated", orderId: ORDER };
        expect(await stand.seatReservation({ id: ID, tableId: TABLE, orderId: ORDER }, host)).toEqual({ orderId: ORDER });
        expect(db.openOrder).not.toHaveBeenCalled();
        db.row = { ...db.row, status: "cancelled", orderId: null };
        await expect(stand.seatReservation({ id: ID, tableId: TABLE, orderId: ORDER }, host)).rejects.toMatchObject({ key: "reservations.closed" });
    });
});
