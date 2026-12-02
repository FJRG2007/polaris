/**
 * The service model end to end through the lib functions the screens call:
 * a check's lines routed by the room its table is in, a caña served the moment
 * it is sent (no ticket, no screen, its stock still taken), a takeaway of only
 * such things ready at once, and a station's bump served directly when the
 * venue has no pass - and back to the station on a recall.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const CANA = "0196f1d2-0000-7000-8000-0000000000a1";
const BURGER = "0196f1d2-0000-7000-8000-0000000000a2";
const SALON = "0196f1d2-0000-7000-8000-00000000r001";
const TERRAZA = "0196f1d2-0000-7000-8000-00000000r002";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    lines: [] as Row[],
    venue: { prepStep: true, passStep: true } as Row,
    stations: [] as Row[],
    tables: new Map<string, string>(),
    takeStock: vi.fn(async () => undefined),
    callWhenReady: vi.fn(async () => false)
}));

vi.mock("@polaris/db", () => {
    const matches = (l: Row, where: Row) => {
        const ids = (where.id as { in: string[] }).in;
        const status = where.status as string | { in: string[] };
        return ids.includes(l.id as string) && (typeof status === "string" ? l.status === status : status.in.includes(l.status as string));
    };
    const lineTable = {
        findMany: vi.fn(async ({ where }: { where: Row }) =>
            db.lines
                .filter((l) => (where.orderId ? l.orderId === where.orderId && l.status !== "void" : where.id ? (where.id as { in: string[] }).in.includes(l.id as string) && (!where.status || l.status === where.status) : true))
                .map((l) => ({ ...l, order: { venueId: "v", label: "", waiterId: null, tableId: null } }))
        ),
        updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
            let count = 0;
            for (const l of db.lines) if (matches(l, where)) { Object.assign(l, data); count++; }
            return { count };
        })
    };
    const client = {
        hospitalityOrderLine: lineTable,
        hospitalityOrder: { findUnique: vi.fn(async () => ({ id: ORDER, venueId: "v", status: "open", taxIncluded: true, tableId: null, serviceBp: 0, channel: "" })) },
        hospitalityVenue: { findUnique: vi.fn(async () => db.venue) },
        hospitalityStation: { findMany: vi.fn(async () => db.stations) },
        hospitalityTable: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (db.tables.has(where.id) ? { roomId: db.tables.get(where.id) } : null)) },
        $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client))
    };
    return { Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} }, prisma: client };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn(), tableWaiting: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/pricing", () => ({ repriceOrder: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: db.takeStock }));
vi.mock("@polaris-app/hospitality/src/lib/pickup", () => ({ callWhenReady: db.callWhenReady }));
vi.mock("@polaris-app/hospitality/src/lib/pickup-push", () => ({ tellGuestsReady: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/delivery", async (load) => ({ ...(await load<object>()), kitchenMoves: vi.fn(async () => false) }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: vi.fn(async () => undefined), touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const till = await import("@polaris-app/hospitality/src/lib/till");
const { routerFor } = await import("@polaris-app/hospitality/src/lib/stations");
const { prisma } = await import("@polaris/db");

const waiter = { id: "u", name: "Ana" };
const line = (id: string, station: string, status = "pending"): Row => ({ id, orderId: ORDER, name: id, quantity: 1, course: 0, seat: 0, station, status, setOf: null, sentAt: null, readyAt: null, servedAt: null });
const station = (key: string, kind: string, roomIds: string[] = [], position = 0): Row => ({ id: `id-${key}`, key, name: "", kind, roomIds, position });

describe("hospitality service steps", () => {
    beforeEach(() => {
        db.venue = { prepStep: true, passStep: true };
        db.stations = [];
        db.takeStock.mockClear();
        db.callWhenReady.mockClear();
    });

    it("routes a line by the room its table is in: each room its own bar, one kitchen for both", async () => {
        db.stations = [station("kitchen", "kitchen", [], 0), station("barra-salon", "bar", [SALON], 1), station("barra-terraza", "bar", [TERRAZA], 2)];
        db.tables = new Map([["t-salon", SALON], ["t-terraza", TERRAZA]]);
        const salon = await routerFor(prisma, "v", "t-salon");
        const terraza = await routerFor(prisma, "v", "t-terraza");
        const barTab = await routerFor(prisma, "v", null);
        expect([salon("bar"), salon("kitchen"), salon("direct")]).toEqual(["barra-salon", "kitchen", ""]);
        expect([terraza("bar"), terraza("kitchen")]).toEqual(["barra-terraza", "kitchen"]);
        expect(barTab("bar")).toBe("barra-salon");
    });

    it("sends every line straight to served once the venue switches preparation off", async () => {
        db.stations = [station("kitchen", "kitchen"), station("bar", "bar", [], 1)];
        db.venue = { prepStep: false, passStep: true };
        const route = await routerFor(prisma, "v", null);
        expect([route("kitchen"), route("bar")]).toEqual(["", ""]);
    });

    it("serves a direct line as it is sent - no station, stock taken - and fires the rest to the kitchen", async () => {
        db.lines = [line(CANA, ""), line(BURGER, "kitchen")];
        const fired = await orders.fireLines(ORDER, null, waiter);
        expect(fired.sort()).toEqual([CANA, BURGER].sort());
        const cana = db.lines.find((l) => l.id === CANA)!;
        expect(cana.status).toBe("served");
        expect(cana.servedAt).toBeInstanceOf(Date);
        expect(db.lines.find((l) => l.id === BURGER)!.status).toBe("sent");
        expect(db.takeStock).toHaveBeenCalledWith("v", { lineIds: expect.arrayContaining([CANA, BURGER]) }, waiter);
        expect(db.callWhenReady).toHaveBeenCalledWith(expect.anything(), [ORDER], waiter, "v");
    });

    it("never calls a takeaway ready on a send with nothing served directly", async () => {
        db.lines = [line(BURGER, "kitchen")];
        await orders.fireLines(ORDER, null, waiter);
        expect(db.callWhenReady).not.toHaveBeenCalled();
    });

    it("keeps routing to the stations when the venue only prints, so the ticket still comes out there", async () => {
        db.stations = [station("kitchen", "kitchen"), station("barra-salon", "bar", [SALON], 1)];
        db.tables = new Map([["t-salon", SALON]]);
        db.venue = { prepStep: true, prepMode: "print", passStep: true };
        const route = await routerFor(prisma, "v", "t-salon");
        expect([route("kitchen"), route("bar"), route("direct")]).toEqual(["kitchen", "barra-salon", ""]);
    });

    it("serves a print-only venue's lines as they are sent: off the screen, never ready, never called at the pickup", async () => {
        db.venue = { prepStep: true, prepMode: "print", passStep: true };
        db.lines = [line(CANA, ""), line(BURGER, "kitchen")];
        const fired = await orders.fireLines(ORDER, null, waiter);
        expect(fired.sort()).toEqual([CANA, BURGER].sort());
        const burger = db.lines.find((l) => l.id === BURGER)!;
        expect(burger.status).toBe("served");
        expect(burger.sentAt).toBeInstanceOf(Date);
        expect(burger.servedAt).toBeInstanceOf(Date);
        // Nobody said it was ready: it stays out of the station's prep times.
        expect(burger.readyAt).toBeNull();
        expect(db.lines.find((l) => l.id === CANA)!.status).toBe("served");
        // The kitchen is still cooking from the paper: a takeaway's number is not called.
        expect(db.callWhenReady).not.toHaveBeenCalled();
        expect(db.takeStock).toHaveBeenCalledWith("v", { lineIds: expect.arrayContaining([CANA, BURGER]) }, waiter);
    });

    it("prints only at the one station that chose it, while the kitchen keeps its screen", async () => {
        db.stations = [station("kitchen", "kitchen"), { ...station("bar", "bar", [], 1), prepMode: "print" }];
        db.lines = [line(CANA, "bar"), line(BURGER, "kitchen")];
        await orders.fireLines(ORDER, null, waiter);
        expect(db.lines.find((l) => l.id === CANA)!.status).toBe("served");
        expect(db.lines.find((l) => l.id === BURGER)!.status).toBe("sent");
    });

    it("keeps today's kitchen screen for a venue stored before modes existed", async () => {
        db.venue = { prepStep: true, passStep: true };
        db.lines = [line(BURGER, "kitchen")];
        await orders.fireLines(ORDER, null, waiter);
        expect(db.lines[0]!.status).toBe("sent");
    });

    it("leaves a bumped line at the pass while the venue has one", async () => {
        db.lines = [line(BURGER, "kitchen", "sent")];
        await till.markLines([BURGER], true, waiter);
        expect(db.lines[0]!.status).toBe("ready");
        expect(db.lines[0]!.servedAt).toBeNull();
    });

    it("serves a bumped line at once with the pass off, and a recall puts it back at the station", async () => {
        db.venue = { prepStep: true, passStep: false };
        db.lines = [line(BURGER, "kitchen", "sent")];
        await till.markLines([BURGER], true, waiter);
        expect(db.lines[0]!.status).toBe("served");
        expect(db.lines[0]!.servedAt).toBeInstanceOf(Date);
        await till.markLines([BURGER], false, waiter);
        expect(db.lines[0]!.status).toBe("sent");
        expect(db.lines[0]!.servedAt).toBeNull();
    });
});
