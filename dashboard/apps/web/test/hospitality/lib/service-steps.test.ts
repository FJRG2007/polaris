/**
 * The service model end to end through the lib functions the screens call:
 * a check's lines routed by the room its table is in, a caña served the moment
 * it is sent (no ticket, no screen, its stock still taken), a takeaway of only
 * such things ready at once, and a station's bump served directly when the
 * venue has no pass - and back to the station on a recall.
 *
 * Also the optional station features, all off by default: a dish made at
 * several stations served only whole, the lines of a course held back by prep
 * time (and read from the stored release time alone), and a kitchen screen
 * pinned to one station.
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
    products: [] as Row[],
    devices: [] as Row[],
    tables: new Map<string, string>(),
    takeStock: vi.fn(async () => undefined),
    callWhenReady: vi.fn(async () => false)
}));

vi.mock("@polaris/db", () => {
    const matches = (l: Row, where: Row) => {
        const ids = (where.id as { in: string[] }).in;
        const status = where.status as string | { in: string[] };
        return (
            ids.includes(l.id as string) &&
            (!status ||
                (typeof status === "string"
                    ? l.status === status
                    : status.in.includes(l.status as string)))
        );
    };
    const lineTable = {
        findMany: vi.fn(async ({ where }: { where: Row }) =>
            db.lines
                .filter((l) => {
                    if (where.orderId) {
                        const orders =
                            typeof where.orderId === "string"
                                ? [where.orderId]
                                : (where.orderId as { in: string[] }).in;
                        return orders.includes(l.orderId as string) && l.status !== "void";
                    }
                    if (where.id)
                        return (
                            (where.id as { in: string[] }).in.includes(l.id as string) &&
                            (!where.status || l.status === where.status)
                        );
                    // The kitchen's read: sent lines of a station, released by the clock.
                    return (
                        l.status === where.status &&
                        (!where.station || l.station === where.station) &&
                        ((where.OR as Row[] | undefined) ?? [{}]).some((o) =>
                            "releaseAt" in o
                                ? o.releaseAt === null
                                    ? !l.releaseAt
                                    : (l.releaseAt as Date | null) !== null &&
                                      (l.releaseAt as Date) <= (o.releaseAt as { lte: Date }).lte
                                : true
                        )
                    );
                })
                .map((l) => ({
                    ...l,
                    order: {
                        venueId: "v",
                        label: "",
                        waiterId: null,
                        tableId: null,
                        ...(l.order as Row | undefined)
                    }
                }))
        ),
        updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
            let count = 0;
            for (const l of db.lines)
                if (matches(l, where)) {
                    Object.assign(l, data);
                    count++;
                }
            return { count };
        })
    };
    const client = {
        hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
        hospitalityOrderLine: lineTable,
        hospitalityOrder: {
            findUnique: vi.fn(async () => ({
                id: ORDER,
                venueId: "v",
                status: "open",
                taxIncluded: true,
                tableId: null,
                serviceBp: 0,
                channel: ""
            }))
        },
        hospitalityVenue: { findUnique: vi.fn(async () => db.venue) },
        hospitalityStation: {
            findMany: vi.fn(async () => db.stations),
            findFirst: vi.fn(
                async ({ where }: { where: Row }) =>
                    db.stations.find((x) => x.id === where.id && x.venueId === where.venueId) ??
                    null
            )
        },
        hospitalityProduct: { findMany: vi.fn(async () => db.products) },
        hospitalityDevice: {
            findFirst: vi.fn(
                async ({ where }: { where: Row }) =>
                    db.devices.find((d) => d.id === where.id && d.venueId === where.venueId) ?? null
            )
        },
        hospitalityTable: {
            findMany: vi.fn(async () => []),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
                db.tables.has(where.id) ? { roomId: db.tables.get(where.id) } : null
            )
        },
        $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client))
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: client
    };
});
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({
    hospitalityT: async () => (key: string) => key
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({
    orderSent: vi.fn(),
    tableWaiting: vi.fn()
}));
vi.mock("@polaris-app/hospitality/src/lib/pricing", () => ({
    repriceOrder: vi.fn(async () => undefined)
}));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: db.takeStock }));
vi.mock("@polaris-app/hospitality/src/lib/pickup", () => ({ callWhenReady: db.callWhenReady }));
vi.mock("@polaris-app/hospitality/src/lib/pickup-push", () => ({
    tellGuestsReady: vi.fn(async () => undefined)
}));
vi.mock("@polaris-app/hospitality/src/lib/delivery", async (load) => ({
    ...(await load<object>()),
    kitchenMoves: vi.fn(async () => false)
}));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({
    ...(await load<object>()),
    audit: vi.fn(async () => undefined),
    touchOrder: vi.fn(async () => undefined)
}));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const till = await import("@polaris-app/hospitality/src/lib/till");
const { routerFor } = await import("@polaris-app/hospitality/src/lib/stations");
const { prisma } = await import("@polaris/db");

const waiter = { id: "u", name: "Ana" };
const line = (id: string, station: string, status = "pending"): Row => ({
    id,
    orderId: ORDER,
    name: id,
    quantity: 1,
    course: 0,
    seat: 0,
    station,
    status,
    setOf: null,
    sentAt: null,
    readyAt: null,
    servedAt: null
});
const station = (key: string, kind: string, roomIds: string[] = [], position = 0): Row => ({
    id: `id-${key}`,
    key,
    name: "",
    kind,
    roomIds,
    position
});

describe("hospitality service steps", () => {
    beforeEach(() => {
        db.venue = { prepStep: true, passStep: true };
        db.stations = [];
        db.products = [];
        db.devices = [];
        db.takeStock.mockClear();
        db.callWhenReady.mockClear();
    });

    it("routes a line by the room its table is in: each room its own bar, one kitchen for both", async () => {
        db.stations = [
            station("kitchen", "kitchen", [], 0),
            station("barra-salon", "bar", [SALON], 1),
            station("barra-terraza", "bar", [TERRAZA], 2)
        ];
        db.tables = new Map([
            ["t-salon", SALON],
            ["t-terraza", TERRAZA]
        ]);
        const salon = await routerFor(prisma, "v", "t-salon");
        const terraza = await routerFor(prisma, "v", "t-terraza");
        const barTab = await routerFor(prisma, "v", null);
        expect([salon("bar"), salon("kitchen"), salon("direct")]).toEqual([
            "barra-salon",
            "kitchen",
            ""
        ]);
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
        expect(db.takeStock).toHaveBeenCalledWith(
            "v",
            { lineIds: expect.arrayContaining([CANA, BURGER]) },
            waiter
        );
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
        expect([route("kitchen"), route("bar"), route("direct")]).toEqual([
            "kitchen",
            "barra-salon",
            ""
        ]);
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
        expect(db.takeStock).toHaveBeenCalledWith(
            "v",
            { lineIds: expect.arrayContaining([CANA, BURGER]) },
            waiter
        );
    });

    it("prints only at the one station that chose it, while the kitchen keeps its screen", async () => {
        db.stations = [
            station("kitchen", "kitchen"),
            { ...station("bar", "bar", [], 1), prepMode: "print" }
        ];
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

describe("optional station features", () => {
    const FRIES = "0196f1d2-0000-7000-8000-0000000000a3";
    const SALAD = "0196f1d2-0000-7000-8000-0000000000a4";
    const STEAK = "0196f1d2-0000-7000-8000-0000000000a5";
    const part = (id: string, station: string, setOf: string, status = "sent"): Row => ({
        ...line(id, station, status),
        setOf
    });
    const sent = (id: string, station: string, extra: Row = {}): Row => ({
        ...line(id, station, "pending"),
        course: 1,
        ...extra
    });

    beforeEach(() => {
        db.venue = { prepStep: true, passStep: true };
        db.stations = [station("kitchen", "kitchen"), station("freidora", "other", [], 1)];
        db.products = [];
        db.devices = [];
    });

    it("serves, with no pass, a dish made at two stations only when the last part is bumped", async () => {
        db.venue = { prepStep: true, passStep: false };
        db.lines = [line(BURGER, "plancha", "sent"), part(FRIES, "freidora", BURGER)];
        await till.markLines([BURGER], true, waiter);
        // The patty is done but waits for the fries: not served alone.
        expect(db.lines.find((l) => l.id === BURGER)!.status).toBe("ready");
        expect(db.lines.find((l) => l.id === FRIES)!.status).toBe("sent");
        await till.markLines([FRIES], true, waiter);
        expect(db.lines.map((l) => l.status)).toEqual(["served", "served"]);
        expect(db.lines.every((l) => l.servedAt instanceof Date)).toBe(true);
    });

    it("serves a part bumped last the same, whichever station finishes first", async () => {
        db.venue = { prepStep: true, passStep: false };
        db.lines = [line(BURGER, "plancha", "sent"), part(FRIES, "freidora", BURGER)];
        await till.markLines([FRIES], true, waiter);
        expect(db.lines.map((l) => l.status)).toEqual(["sent", "ready"]);
        await till.markLines([BURGER], true, waiter);
        expect(db.lines.map((l) => l.status)).toEqual(["served", "served"]);
    });

    it("leaves a set menu's dishes and a dish with no part served one by one with no pass", async () => {
        db.venue = { prepStep: true, passStep: false };
        db.lines = [
            line("menu", "", "set"),
            part("d1", "kitchen", "menu"),
            part("d2", "bar", "menu"),
            line(SALAD, "kitchen", "sent")
        ];
        await till.markLines(["d1", SALAD], true, waiter);
        expect(db.lines.map((l) => l.status)).toEqual(["set", "served", "sent", "served"]);
    });

    it("leaves every part ready at the pass, which offers them only whole", async () => {
        db.lines = [line(BURGER, "plancha", "sent"), part(FRIES, "freidora", BURGER)];
        await till.markLines([BURGER], true, waiter);
        expect(db.lines.map((l) => l.status)).toEqual(["ready", "sent"]);
    });

    it("holds the shorter dish of a course back so it finishes with the longest, when the venue turns it on", async () => {
        db.venue = { prepStep: true, passStep: true, fireByPrep: true };
        db.products = [
            { id: "p-steak", prepMinutes: 18 },
            { id: "p-salad", prepMinutes: 4 }
        ];
        db.lines = [
            sent(STEAK, "kitchen", { productId: "p-steak" }),
            sent(SALAD, "kitchen", { productId: "p-salad" })
        ];
        const before = Date.now();
        await orders.fireLines(ORDER, null, waiter);
        const steak = db.lines.find((l) => l.id === STEAK)!;
        const salad = db.lines.find((l) => l.id === SALAD)!;
        expect(steak.status).toBe("sent");
        expect(steak.releaseAt ?? null).toBeNull();
        // 18 - 4 minutes after it was sent.
        const wait = (salad.releaseAt as Date).getTime() - (salad.sentAt as Date).getTime();
        expect(wait).toBe(14 * 60_000);
        expect((salad.sentAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    });

    it("never holds anything back with the setting off, a station off, or a product with no prep time", async () => {
        db.products = [
            { id: "p-steak", prepMinutes: 18 },
            { id: "p-salad", prepMinutes: 4 }
        ];
        const lines = () => [
            sent(STEAK, "kitchen", { productId: "p-steak" }),
            sent(SALAD, "kitchen", { productId: "p-salad" })
        ];
        db.lines = lines();
        await orders.fireLines(ORDER, null, waiter);
        expect(db.lines.every((l) => !l.releaseAt)).toBe(true);
        db.venue = { prepStep: true, passStep: true, fireByPrep: true };
        db.stations = [{ ...station("kitchen", "kitchen"), fireByPrep: "off" }];
        db.lines = lines();
        await orders.fireLines(ORDER, null, waiter);
        expect(db.lines.every((l) => !l.releaseAt)).toBe(true);
        db.stations = [];
        db.products = [
            { id: "p-steak", prepMinutes: null },
            { id: "p-salad", prepMinutes: null }
        ];
        db.lines = lines();
        await orders.fireLines(ORDER, null, waiter);
        expect(db.lines.every((l) => !l.releaseAt)).toBe(true);
    });

    it("turns a station on by itself while the venue is off, and holds a part with its dish", async () => {
        db.stations = [
            { ...station("kitchen", "kitchen"), fireByPrep: "on" },
            station("freidora", "other", [], 1)
        ];
        db.products = [
            { id: "p-steak", prepMinutes: 18 },
            { id: "p-salad", prepMinutes: 4 }
        ];
        db.lines = [
            sent(STEAK, "kitchen", { productId: "p-steak" }),
            sent(SALAD, "kitchen", { productId: "p-salad" }),
            { ...sent(FRIES, "kitchen", { productId: null }), setOf: SALAD }
        ];
        await orders.fireLines(ORDER, null, waiter);
        const at = (id: string) => (db.lines.find((l) => l.id === id)!.releaseAt as Date).getTime();
        expect(at(FRIES)).toBe(at(SALAD));
    });

    it("shows a held line to its station only from its stored release time, however long ago the server restarted", async () => {
        const now = new Date("2026-12-16T20:00:00Z");
        const waiting = {
            ...line(SALAD, "kitchen", "sent"),
            sentAt: new Date(now.getTime() - 60_000),
            releaseAt: new Date(now.getTime() + 60_000)
        };
        const out = {
            ...line(STEAK, "kitchen", "sent"),
            sentAt: new Date(now.getTime() - 60_000),
            releaseAt: null
        };
        db.lines = [waiting, out].map((l) => ({
            ...l,
            createdAt: new Date(now.getTime() - 120_000),
            productId: null,
            remakeOf: null,
            setName: "",
            note: "",
            modifiers: [],
            order: {
                id: ORDER,
                tableId: null,
                label: "T1",
                waiterName: "",
                allergies: [],
                channel: "",
                note: "",
                noteTarget: ""
            }
        }));
        const first = await till.readKitchen("v", "kitchen", now);
        expect(first.flatMap((t) => t.lines.map((l) => l.id))).toEqual([STEAK]);
        const later = await till.readKitchen("v", "kitchen", new Date(now.getTime() + 61_000));
        expect(later.flatMap((t) => t.lines.map((l) => l.id)).sort()).toEqual(
            [SALAD, STEAK].sort()
        );
        // Its wait is not cooking time: the ticket counts from the release.
        expect(later[0]!.lines.find((l) => l.id === SALAD)!.sentAt).toBe(
            new Date(now.getTime() + 60_000).toISOString()
        );
    });

    it("pins a kitchen screen to its station only when it is a kitchen screen of that venue", async () => {
        const devices = await import("@polaris-app/hospitality/src/lib/devices");
        db.stations = [{ ...station("freidora", "other"), venueId: "v" }];
        db.devices = [{ id: "dev", venueId: "v", role: "kds", stationId: "id-freidora" }];
        expect(await devices.pinnedStationOf("dev", "v")).toBe("freidora");
        // A device of another venue, one unpinned, one that is not a screen, and a station that was removed.
        expect(await devices.pinnedStationOf("dev", "other")).toBeNull();
        db.devices = [{ id: "dev", venueId: "v", role: "kds", stationId: null }];
        expect(await devices.pinnedStationOf("dev", "v")).toBeNull();
        db.devices = [{ id: "dev", venueId: "v", role: "handheld", stationId: "id-freidora" }];
        expect(await devices.pinnedStationOf("dev", "v")).toBeNull();
        db.devices = [{ id: "dev", venueId: "v", role: "kds", stationId: "id-gone" }];
        expect(await devices.pinnedStationOf("dev", "v")).toBeNull();
    });
});
