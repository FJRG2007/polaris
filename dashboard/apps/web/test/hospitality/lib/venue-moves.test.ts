/**
 * A room moved to a venue of its own, through the functions the Rooms page
 * calls, against an in-memory database: the preview names what goes and what
 * stops it, the move takes the room, its area, its own station, the people
 * and devices that worked only there and its bookings, gives the new venue
 * its own numbering and this venue's prices - and leaves every sale where it
 * was made. A retried move runs once, a check still open stops it, and Undo
 * puts everything back.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    rows: {} as Record<string, Row[]>,
    audit: vi.fn(async () => undefined),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const same = (a: unknown, b: unknown) =>
        a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
    const test = (value: unknown, cond: unknown): boolean => {
        if (
            cond === null ||
            typeof cond !== "object" ||
            cond instanceof Date ||
            Array.isArray(cond)
        )
            return same(value, cond);
        const c = cond as Record<string, unknown>;
        if ("in" in c && !(c.in as unknown[]).some((x) => same(value, x))) return false;
        if ("notIn" in c && (c.notIn as unknown[]).some((x) => same(value, x))) return false;
        if (
            "not" in c &&
            (c.not === null ? value === null || value === undefined : same(value, c.not))
        )
            return false;
        if ("gte" in c && !(value !== null && (value as number) >= (c.gte as number))) return false;
        if ("gt" in c && !(value !== null && (value as number) > (c.gt as number))) return false;
        if ("has" in c && !(Array.isArray(value) && value.includes(c.has))) return false;
        return true;
    };
    const matches = (row: Row, where: Record<string, unknown> = {}): boolean =>
        Object.entries(where).every(([key, cond]) =>
            key === "NOT"
                ? !matches(row, cond as Record<string, unknown>)
                : key === "OR"
                  ? (cond as Record<string, unknown>[]).some((w) => matches(row, w))
                  : key === "AND"
                    ? (cond as Record<string, unknown>[]).every((w) => matches(row, w))
                    : test(row[key] ?? null, cond)
        );
    const model = (name: string) => {
        const all = () => (db.rows[name] ??= []);
        // What a select names, as the client answers (a room's tables included); every field without one.
        const shape = (row: Row, select?: Record<string, unknown>) => {
            const full =
                name === "hospitalityRoom"
                    ? {
                          ...row,
                          tables: (db.rows.hospitalityTable ?? []).filter(
                              (t) => t.roomId === row.id
                          )
                      }
                    : { ...row };
            return select
                ? Object.fromEntries(Object.keys(select).map((k) => [k, (full as Row)[k] ?? null]))
                : full;
        };
        type Args = {
            where?: Record<string, unknown>;
            select?: Record<string, unknown>;
            orderBy?: Record<string, string> | Record<string, string>[];
            distinct?: string[];
            data?: Row | Row[];
        };
        const list = (args: Args = {}) => {
            let out = all().filter((r) => matches(r, args.where));
            for (const order of [args.orderBy ?? []].flat().reverse()) {
                const [[field, dir]] = Object.entries(order) as [[string, string]];
                out = [...out].sort(
                    (a, b) =>
                        ((a[field] as number) > (b[field] as number)
                            ? 1
                            : (a[field] as number) < (b[field] as number)
                              ? -1
                              : 0) * (dir === "desc" ? -1 : 1)
                );
            }
            if (args.distinct) {
                const seen = new Set<string>();
                out = out.filter((r) => {
                    const key = args.distinct!.map((f) => String(r[f])).join("|");
                    return seen.has(key) ? false : (seen.add(key), true);
                });
            }
            return out.map((r) => shape(r, args.select));
        };
        return {
            findMany: vi.fn(async (args?: Args) => list(args)),
            findUnique: vi.fn(async (args: Args) => list(args)[0] ?? null),
            findFirst: vi.fn(async (args: Args) => list(args)[0] ?? null),
            findUniqueOrThrow: vi.fn(async (args: Args) => list(args)[0]!),
            count: vi.fn(async (args?: Args) => list(args).length),
            aggregate: vi.fn(async () => ({
                _max: { position: Math.max(0, ...all().map((r) => (r.position as number) ?? 0)) }
            })),
            create: vi.fn(async ({ data }: { data: Row }) => {
                // The database's own defaults for what these tests read back.
                const defaults =
                    name === "hospitalityVenueMove" ? { at: new Date(), undoneAt: null } : {};
                const row = { id: data.id ?? `made-${all().length}-${name}`, ...defaults, ...data };
                all().push(row);
                return row;
            }),
            createMany: vi.fn(
                async ({ data }: { data: Row[] }) => (
                    all().push(...data.map((d) => ({ ...d }))),
                    { count: data.length }
                )
            ),
            update: vi.fn(
                async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
                    const row = all().find((r) => matches(r, where))!;
                    Object.assign(row, data);
                    return row;
                }
            ),
            updateMany: vi.fn(
                async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
                    const hit = all().filter((r) => matches(r, where));
                    for (const r of hit) Object.assign(r, data);
                    return { count: hit.length };
                }
            )
        };
    };
    const names = [
        "hospitalityVenue",
        "hospitalityRoom",
        "hospitalityTable",
        "hospitalityArea",
        "hospitalityStation",
        "hospitalityStaff",
        "hospitalityDevice",
        "hospitalityShift",
        "hospitalityReservation",
        "hospitalityRouting",
        "hospitalityOrder",
        "hospitalityClockEvent",
        "hospitalityPriceOverride",
        "hospitalityProduct",
        "hospitalityVenueMove",
        "hospitalityAuditEvent"
    ];
    const client: Record<string, unknown> = Object.fromEntries(names.map((n) => [n, model(n)]));
    client.$transaction = vi.fn(async (run: (tx: unknown) => Promise<unknown>) => {
        // All or nothing, as the database does: a refusal halfway leaves every row as it was.
        const before = structuredClone(db.rows);
        try {
            return await run(client);
        } catch (caught) {
            db.rows = before;
            throw caught;
        }
    });
    return {
        Prisma: { DbNull: "DbNull", TransactionIsolationLevel: { Serializable: "Serializable" } },
        prisma: client
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({
    ...(await load<object>()),
    audit: db.audit
}));

const moves = await import("@polaris-app/hospitality/src/lib/venue-moves");
const staff = await import("@polaris-app/hospitality/src/lib/staff");
const pricing = await import("@polaris-app/hospitality/src/lib/pricing");
const { hashLinkPassword } = await import("@polaris/core/link-password");

const u = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const A = u(1);
const OTHER = u(2);
const DINING = u(11);
const TERRACE = u(12);
const AREA = u(21);
const manager = { id: "m", name: "Marta" };
const newVenue = (ticketPrefix: string, invoicePrefix: string) => ({
    kind: "new" as const,
    venue: {
        name: "Terraza Sur",
        businessName: "Terraza Sur SL",
        taxId: "B12345678",
        address: "",
        ticketPrefix,
        invoicePrefix,
        copyPrices: true
    }
});
const rows = (name: string) => db.rows[name] ?? [];
const one = (name: string, id: string) => rows(name).find((r) => r.id === id)!;

beforeEach(() => {
    db.audit.mockClear();
    db.rows = {
        hospitalityVenue: [
            {
                id: A,
                name: "Casa Pepe",
                taxId: "B12345678",
                ticketPrefix: "T",
                invoicePrefix: "F",
                currency: "EUR",
                country: "ES",
                taxRates: { standard: 2100 },
                pricesIncludeTax: true,
                cashRoundingCents: 0,
                timeZone: "",
                dayEndsAt: 360,
                staffMode: "tap",
                prepStep: true,
                passStep: true,
                prepMode: "screen",
                freeAfterPaying: false,
                voidReasons: [],
                compReasons: [],
                discountLimits: null,
                serviceBp: 0,
                promoStacking: "best",
                tenders: null,
                tipsEnabled: false,
                tipPercents: [5],
                tipPool: null,
                clockWeeklyMinutes: null,
                footer: "Gracias",
                position: 0,
                printers: { stations: { "terrace-bar": "printer-1" } }
            },
            {
                id: OTHER,
                name: "Bar Centro",
                taxId: "A87654321",
                ticketPrefix: "T",
                invoicePrefix: "F",
                position: 1,
                printers: null
            }
        ],
        hospitalityRoom: [
            { id: DINING, venueId: A, areaId: null, name: "Dining", position: 0 },
            { id: TERRACE, venueId: A, areaId: AREA, name: "Terrace", position: 1 }
        ],
        hospitalityTable: [
            { id: u(101), roomId: DINING, name: "1", createdAt: 1 },
            { id: u(111), roomId: TERRACE, name: "T1", createdAt: 2 }
        ],
        hospitalityArea: [{ id: AREA, venueId: A, name: "Terrace", ownTill: false }],
        hospitalityStation: [
            {
                id: u(201),
                venueId: A,
                key: "kitchen",
                name: "",
                kind: "kitchen",
                areaId: null,
                roomIds: []
            },
            {
                id: u(202),
                venueId: A,
                key: "terrace-bar",
                name: "Terrace bar",
                kind: "bar",
                areaId: null,
                roomIds: [TERRACE]
            }
        ],
        hospitalityStaff: [
            {
                id: u(301),
                venueId: A,
                name: "Ana",
                areaIds: [AREA],
                alsoVenueIds: [],
                active: true
            },
            { id: u(302), venueId: A, name: "Luis", areaIds: [], alsoVenueIds: [], active: true }
        ],
        hospitalityDevice: [
            {
                id: u(401),
                venueId: A,
                name: "Terrace PDA",
                areaIds: [AREA],
                stationId: null,
                staffId: u(301),
                revokedAt: null
            }
        ],
        hospitalityReservation: [
            {
                id: u(501),
                venueId: A,
                status: "booked",
                tableId: u(111),
                roomId: null,
                at: new Date(Date.now() + 86_400_000)
            }
        ],
        hospitalityOrder: [
            {
                id: u(601),
                venueId: A,
                tableId: u(111),
                areaId: AREA,
                status: "paid",
                ticketNo: "T2026-000001",
                total: 1200
            }
        ],
        hospitalityPriceOverride: [{ venueId: A, productId: u(701), price: 250, available: true }],
        hospitalityProduct: [{ id: u(701), price: 200 }],
        hospitalityClockEvent: [],
        hospitalityShift: [],
        hospitalityRouting: [],
        hospitalityVenueMove: []
    };
});

describe("moving a room to a venue of its own", () => {
    it("previews what goes and refuses a numbering the business already uses", async () => {
        const clash = await moves.previewMove({
            venueId: A,
            roomIds: [TERRACE],
            target: newVenue("T", "G"),
            staffIds: null,
            deviceIds: null
        });
        expect(clash.seriesClash).toBe("T");
        const preview = await moves.previewMove({
            venueId: A,
            roomIds: [TERRACE],
            target: newVenue("TS", "FS"),
            staffIds: null,
            deviceIds: null
        });
        expect(preview.seriesClash).toBeNull();
        expect(preview.rooms).toEqual([{ id: TERRACE, name: "Terrace", tables: 1 }]);
        expect(preview.areas.map((a) => a.name)).toEqual(["Terrace"]);
        expect(preview.stations.map((s) => s.name)).toEqual(["Terrace bar"]);
        expect(preview.staff).toEqual([
            { id: u(301), name: "Ana", suggested: true },
            { id: u(302), name: "Luis", suggested: false }
        ]);
        expect(preview.bookings).toBe(1);
        expect(preview.priceChanges).toBe(0);
        await expect(
            moves.moveRooms(
                {
                    id: u(800),
                    venueId: A,
                    roomIds: [TERRACE],
                    target: newVenue("T", "G"),
                    staffIds: null,
                    deviceIds: null
                },
                manager
            )
        ).rejects.toMatchObject({ key: "moves.seriesTaken" });
    });

    it("moves the room and what served only it, keeps every sale where it was made, and runs once", async () => {
        const input = {
            id: u(800),
            venueId: A,
            roomIds: [TERRACE],
            target: newVenue("TS", "FS"),
            staffIds: null,
            deviceIds: null
        };
        const { venueId } = await moves.moveRooms(input, manager);
        expect(venueId).not.toBe(A);
        const made = one("hospitalityVenue", venueId);
        expect(made).toMatchObject({
            name: "Terraza Sur",
            taxId: "B12345678",
            ticketPrefix: "TS",
            invoicePrefix: "FS",
            currency: "EUR",
            staffMode: "tap",
            footer: "Gracias"
        });
        expect(made.printers).toEqual({ stations: { "terrace-bar": "printer-1" } });
        expect(one("hospitalityRoom", TERRACE)).toMatchObject({ venueId, areaId: AREA });
        expect(one("hospitalityRoom", DINING).venueId).toBe(A);
        expect(one("hospitalityArea", AREA).venueId).toBe(venueId);
        expect(one("hospitalityStation", u(202)).venueId).toBe(venueId);
        expect(one("hospitalityStation", u(201)).venueId).toBe(A);
        expect(one("hospitalityStaff", u(301)).venueId).toBe(venueId);
        expect(one("hospitalityStaff", u(302)).venueId).toBe(A);
        expect(one("hospitalityDevice", u(401))).toMatchObject({ venueId, staffId: u(301) });
        expect(one("hospitalityReservation", u(501)).venueId).toBe(venueId);
        expect(rows("hospitalityPriceOverride").filter((o) => o.venueId === venueId)).toEqual([
            { venueId, productId: u(701), price: 250, available: true }
        ]);
        // The sale stays with the venue that made it, on its numbering.
        expect(one("hospitalityOrder", u(601))).toMatchObject({
            venueId: A,
            ticketNo: "T2026-000001"
        });
        expect(
            db.audit.mock.calls.map(
                (c) =>
                    [(c as unknown[])[2] as { venueId: string; kind: string }].map((e) => [
                        e.venueId,
                        e.kind
                    ])[0]
            )
        ).toEqual([
            [A, "rooms.moveOut"],
            [venueId, "rooms.moveIn"]
        ]);

        // The same move sent again (a retry after a lost answer) makes nothing more.
        expect(await moves.moveRooms(input, manager)).toEqual({ venueId });
        expect(rows("hospitalityVenue")).toHaveLength(3);
        expect(rows("hospitalityVenueMove")).toHaveLength(1);
    });

    it("is stopped by a check still open on one of its tables, and changes nothing", async () => {
        rows("hospitalityOrder").push({ id: u(602), venueId: A, tableId: u(111), status: "open" });
        await expect(
            moves.moveRooms(
                {
                    id: u(801),
                    venueId: A,
                    roomIds: [TERRACE],
                    target: newVenue("TS", "FS"),
                    staffIds: null,
                    deviceIds: null
                },
                manager
            )
        ).rejects.toMatchObject({
            key: "moves.blockLiveCheck",
            values: { room: "Terrace", table: "T1" }
        });
        expect(rows("hospitalityVenue")).toHaveLength(2);
        expect(one("hospitalityRoom", TERRACE).venueId).toBe(A);
    });

    it("merges into a venue that exists and puts everything back on Undo", async () => {
        const { venueId } = await moves.moveRooms(
            {
                id: u(802),
                venueId: A,
                roomIds: [DINING, TERRACE],
                target: { kind: "existing", venueId: OTHER },
                staffIds: null,
                deviceIds: null
            },
            manager
        );
        expect(venueId).toBe(OTHER);
        expect(rows("hospitalityRoom").every((r) => r.venueId === OTHER)).toBe(true);
        expect(rows("hospitalityStaff").every((r) => r.venueId === OTHER)).toBe(true);
        // A check taken after the merge belongs to the venue that took it, and stays there on Undo.
        rows("hospitalityOrder").push({
            id: u(603),
            venueId: OTHER,
            tableId: u(101),
            status: "paid"
        });
        const listed = await moves.listMoves(A);
        expect(listed[0]).toMatchObject({
            fromName: "Casa Pepe",
            toName: "Bar Centro",
            rooms: ["Dining", "Terrace"],
            merge: true,
            undoable: true
        });

        await moves.undoMove({ venueId: A, moveId: u(802) }, manager);
        expect(rows("hospitalityRoom").map((r) => [r.id, r.venueId, r.areaId])).toEqual([
            [DINING, A, null],
            [TERRACE, A, AREA]
        ]);
        expect(one("hospitalityArea", AREA).venueId).toBe(A);
        expect(one("hospitalityStaff", u(301))).toMatchObject({ venueId: A, areaIds: [AREA] });
        expect(one("hospitalityDevice", u(401))).toMatchObject({
            venueId: A,
            areaIds: [AREA],
            staffId: null
        });
        expect(one("hospitalityOrder", u(603)).venueId).toBe(OTHER);
        expect((await moves.listMoves(A))[0]).toMatchObject({ undoable: false });
        expect((await moves.listMoves(A))[0]!.undoneAt).not.toBeNull();
    });

    it("refuses Undo while a moved room has a check open", async () => {
        await moves.moveRooms(
            {
                id: u(803),
                venueId: A,
                roomIds: [TERRACE],
                target: newVenue("TS", "FS"),
                staffIds: null,
                deviceIds: null
            },
            manager
        );
        const venueId = one("hospitalityRoom", TERRACE).venueId as string;
        rows("hospitalityOrder").push({ id: u(604), venueId, tableId: u(111), status: "billed" });
        await expect(moves.undoMove({ venueId: A, moveId: u(803) }, manager)).rejects.toMatchObject(
            { key: "moves.blockLiveCheck" }
        );
        expect(one("hospitalityRoom", TERRACE).venueId).toBe(venueId);
    });

    it("refuses Undo when a station of the same name was made where the rooms return, and changes nothing", async () => {
        await moves.moveRooms(
            {
                id: u(804),
                venueId: A,
                roomIds: [TERRACE],
                target: newVenue("TS", "FS"),
                staffIds: null,
                deviceIds: null
            },
            manager
        );
        const venueId = one("hospitalityRoom", TERRACE).venueId as string;
        rows("hospitalityStation").push({
            id: u(203),
            venueId: A,
            key: "terrace-bar",
            name: "New bar",
            kind: "bar",
            areaId: null,
            roomIds: []
        });
        await expect(moves.undoMove({ venueId: A, moveId: u(804) }, manager)).rejects.toMatchObject(
            { key: "moves.undoStationTaken", values: { name: "New bar" } }
        );
        expect(one("hospitalityRoom", TERRACE).venueId).toBe(venueId);
        expect(one("hospitalityStation", u(202)).venueId).toBe(venueId);
    });

    it("brings back on Undo the bookings taken for the moved rooms while they were away", async () => {
        await moves.moveRooms(
            {
                id: u(805),
                venueId: A,
                roomIds: [TERRACE],
                target: newVenue("TS", "FS"),
                staffIds: null,
                deviceIds: null
            },
            manager
        );
        const venueId = one("hospitalityRoom", TERRACE).venueId as string;
        rows("hospitalityReservation").push({
            id: u(502),
            venueId,
            status: "booked",
            tableId: null,
            roomId: TERRACE,
            at: new Date(Date.now() + 172_800_000)
        });
        await moves.undoMove({ venueId: A, moveId: u(805) }, manager);
        expect(one("hospitalityReservation", u(501)).venueId).toBe(A);
        expect(one("hospitalityReservation", u(502)).venueId).toBe(A);
    });

    it("refuses Undo of a move whose rooms a later move took on, until that one is undone", async () => {
        const { venueId } = await moves.moveRooms(
            {
                id: u(806),
                venueId: A,
                roomIds: [TERRACE],
                target: newVenue("TS", "FS"),
                staffIds: null,
                deviceIds: null
            },
            manager
        );
        await moves.moveRooms(
            {
                id: u(807),
                venueId,
                roomIds: [TERRACE],
                target: { kind: "existing", venueId: OTHER },
                staffIds: [],
                deviceIds: []
            },
            manager
        );
        expect((await moves.listMoves(A))[0]).toMatchObject({ id: u(806), undoable: false });
        await expect(moves.undoMove({ venueId: A, moveId: u(806) }, manager)).rejects.toMatchObject(
            { key: "moves.laterMove" }
        );
        expect(one("hospitalityRoom", TERRACE).venueId).toBe(OTHER);
        await moves.undoMove({ venueId: OTHER, moveId: u(807) }, manager);
        await moves.undoMove({ venueId: A, moveId: u(806) }, manager);
        expect(one("hospitalityRoom", TERRACE).venueId).toBe(A);
    });
});

describe("archiving the venue a merge left empty", () => {
    it("is refused while it still has a room, and afterwards hides it until restored", async () => {
        await expect(moves.archiveVenue(A, manager)).rejects.toMatchObject({
            key: "venues.archiveRooms",
            values: { count: 2 }
        });
        await moves.moveRooms(
            {
                id: u(804),
                venueId: A,
                roomIds: [DINING, TERRACE],
                target: { kind: "existing", venueId: OTHER },
                staffIds: null,
                deviceIds: null
            },
            manager
        );
        await moves.archiveVenue(A, manager);
        expect(one("hospitalityVenue", A).archivedAt).toBeInstanceOf(Date);
        expect((await moves.listArchivedVenues()).map((v) => v.id)).toEqual([A]);
        // Its sales stay where they were made.
        expect(one("hospitalityOrder", u(601)).venueId).toBe(A);
        // The venue the rooms went to is the only open one now: it is never archived.
        await expect(moves.archiveVenue(OTHER, manager)).rejects.toMatchObject({
            key: "venues.archiveRooms"
        });
        await moves.unarchiveVenue(A, manager);
        expect(one("hospitalityVenue", A).archivedAt).toBeNull();
    });

    it("is refused while a device is still linked to it, and for the last open venue", async () => {
        rows("hospitalityRoom").length = 0;
        await expect(moves.archiveVenue(A, manager)).rejects.toMatchObject({
            key: "venues.archiveDevices",
            values: { count: 1 }
        });
        one("hospitalityDevice", u(401)).revokedAt = new Date();
        one("hospitalityVenue", OTHER).archivedAt = new Date();
        await expect(moves.archiveVenue(A, manager)).rejects.toMatchObject({
            key: "venues.archiveLast"
        });
    });

    it("refuses a move into an archived venue", async () => {
        one("hospitalityVenue", OTHER).archivedAt = new Date();
        await expect(
            moves.previewMove({
                venueId: A,
                roomIds: [TERRACE],
                target: { kind: "existing", venueId: OTHER },
                staffIds: null,
                deviceIds: null
            })
        ).rejects.toMatchObject({ key: "moves.venueGone" });
    });
});

describe("one person at several venues", () => {
    it("adds a venue only with their PIN, then serves there too and leaves it from there", async () => {
        one("hospitalityStaff", u(301)).pinHash = await hashLinkPassword("4821");
        Object.assign(one("hospitalityStaff", u(301)), { role: "waiter", alsoVenueIds: [] });
        Object.assign(one("hospitalityStaff", u(302)), { role: "waiter", alsoVenueIds: [] });
        const input = { venueId: A, staffId: u(301), alsoVenueIds: [OTHER] };
        await expect(staff.setStaffVenues(input, manager)).rejects.toMatchObject({
            key: "staff.pinToShare"
        });
        await expect(
            staff.setStaffVenues({ ...input, pin: "1111" }, manager)
        ).rejects.toMatchObject({ key: "staff.wrongPin" });
        // Someone at the other venue already has that PIN: an approval there must name one person.
        rows("hospitalityStaff").push({
            id: u(310),
            venueId: OTHER,
            name: "Rosa",
            role: "manager",
            active: true,
            areaIds: [],
            alsoVenueIds: [],
            pinHash: await hashLinkPassword("4821")
        });
        await expect(
            staff.setStaffVenues({ ...input, pin: "4821" }, manager)
        ).rejects.toMatchObject({ key: "managers.pinTaken" });
        one("hospitalityStaff", u(310)).pinHash = await hashLinkPassword("7350");
        expect(await staff.setStaffVenues({ ...input, pin: "4821" }, manager)).toEqual([OTHER]);

        const there = await staff.readServers(OTHER);
        expect(there.find((p) => p.id === u(301))).toMatchObject({
            name: "Ana",
            homeVenueId: A,
            alsoVenueIds: [OTHER]
        });
        // Let go from the other venue, they stay at their own.
        await staff.removeServer(OTHER, u(301), manager);
        expect(one("hospitalityStaff", u(301))).toMatchObject({
            venueId: A,
            active: true,
            alsoVenueIds: []
        });
    });

    it("refuses an archived venue and a person of another venue", async () => {
        one("hospitalityVenue", OTHER).archivedAt = new Date();
        await expect(
            staff.setStaffVenues({ venueId: A, staffId: u(302), alsoVenueIds: [OTHER] }, manager)
        ).rejects.toMatchObject({ key: "moves.venueGone" });
        await expect(
            staff.setStaffVenues({ venueId: OTHER, staffId: u(302), alsoVenueIds: [] }, manager)
        ).rejects.toMatchObject({ key: "staff.gone" });
    });
});

describe("the area a check sells at", () => {
    it("is the brand a takeaway was opened with, and none without one", async () => {
        rows("hospitalityArea").push({
            id: u(30),
            venueId: A,
            name: "Burger Lab",
            brand: true,
            menuMode: "own",
            surchargeKind: "none",
            surchargeValue: 0,
            minimumSpend: 0
        });
        const { prisma } = await import("@polaris/db");
        expect(await pricing.areaOfOrder(prisma, { tableId: null, areaId: u(30) })).toEqual({
            id: u(30),
            menuMode: "own",
            surchargeKind: "none",
            surchargeValue: 0,
            minimumSpend: 0
        });
        expect(await pricing.areaOfOrder(prisma, { tableId: null, areaId: null })).toBeNull();
    });
});
