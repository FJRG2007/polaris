/**
 * The time clock on the server: a person with a PIN clocks with it, a wrong
 * one counts as a guess; a clocking replayed from a device's offline queue is
 * stored once and at the time it was pressed; a device reaches only its own
 * venue; a manager's correction is a row of its own beside the clocking, never
 * a change to it; and a person reads their own hours only with their PIN.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const OTHER_VENUE = "0196f1d2-0000-7000-8000-0000000000a2";
const ANA = "0196f1d2-0000-7000-8000-0000000000b1";
const LUIS = "0196f1d2-0000-7000-8000-0000000000b2";
const CLOCKING = "0196f1d2-0000-7000-8000-0000000000c1";
const DEVICE = "0196f1d2-0000-7000-8000-0000000000d1";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    venues: [] as Row[],
    staff: [] as Row[],
    events: [] as Row[],
    amendments: [] as Row[],
    tags: [] as Row[],
    failures: 0,
    audit: vi.fn(async () => undefined),
    created: vi.fn(),
    amended: vi.fn(),
    eventUpdate: vi.fn(),
    eventDelete: vi.fn()
}));

vi.mock("@polaris/core/link-password", () => ({
    hashLinkPassword: async (pin: string) => `h:${pin}`,
    verifyLinkPassword: async (pin: string, hash: string) => hash === `h:${pin}`
}));

// "Works at the venue" (model/staff-venues) read as the venue it names: these people have no other venues.
const atVenue = <W extends Record<string, unknown>>(w: W): W => {
    const or = w.OR as Array<{ venueId?: string; alsoVenueIds?: unknown }> | undefined;
    if (or?.[0]?.venueId !== undefined && or[1]?.alsoVenueIds) {
        const { OR: _or, ...rest } = w;
        return { ...rest, venueId: or[0].venueId } as unknown as W;
    }
    const and = w.AND as Array<Record<string, unknown>> | undefined;
    return and ? (Object.assign({}, ...and.map(atVenue)) as W) : w;
};

vi.mock("@polaris/db", () => {
    const matches = (row: Row, where: Row = {}): boolean =>
        Object.entries(where).every(([key, want]) => {
            if (want && typeof want === "object" && !(want instanceof Date)) {
                const range = want as { gte?: Date; lt?: Date; in?: unknown[] };
                const value = row[key];
                if (range.in) return range.in.includes(value);
                if (value instanceof Date) return (!range.gte || value >= range.gte) && (!range.lt || value < range.lt);
                return true;
            }
            return row[key] === want;
        });
    const client = {
        hospitalityVenue: {
            findUnique: vi.fn(async ({ where }: { where: Row }) => db.venues.find((v) => v.id === where.id) ?? null),
            findFirst: vi.fn(async () => db.venues[0] ?? null),
            updateMany: vi.fn(async () => ({ count: 1 }))
        },
        hospitalityStaff: {
            findFirst: vi.fn(async ({ where }: { where: Row }) => db.staff.find((s) => matches(s, atVenue(where))) ?? null),
            findMany: vi.fn(async ({ where }: { where: Row }) => db.staff.filter((s) => s.venueId === atVenue(where).venueId)),
            updateMany: vi.fn(async () => ({ count: 1 }))
        },
        hospitalityClockEvent: {
            findUnique: vi.fn(async ({ where }: { where: Row }) => db.events.find((e) => e.id === where.id) ?? null),
            findFirst: vi.fn(async ({ where }: { where: Row }) => db.events.find((e) => matches(e, where)) ?? null),
            findMany: vi.fn(async ({ where }: { where: Row }) => db.events.filter((e) => matches(e, where))),
            create: vi.fn(async ({ data }: { data: Row }) => {
                db.created(data);
                db.events.push(data);
                return data;
            }),
            update: db.eventUpdate,
            delete: db.eventDelete
        },
        hospitalityClockAmendment: {
            findMany: vi.fn(async ({ where }: { where: Row }) => db.amendments.filter((a) => matches(a, where))),
            findFirst: vi.fn(async ({ where }: { where: Row }) => db.amendments.find((a) => matches(a, where)) ?? null),
            create: vi.fn(async ({ data }: { data: Row }) => {
                const row = { id: `amend-${db.amendments.length + 1}`, createdAt: new Date(), ...data };
                db.amended(data);
                db.amendments.push(row);
                return { id: row.id };
            })
        },
        hospitalityClockTag: {
            findUnique: vi.fn(async ({ where }: { where: { venueId_hash: Row } }) => db.tags.find((x) => x.venueId === where.venueId_hash.venueId && x.hash === where.venueId_hash.hash) ?? null),
            findMany: vi.fn(async () => db.tags),
            create: vi.fn(async ({ data }: { data: Row }) => void db.tags.push(data)),
            deleteMany: vi.fn(async () => ({ count: 1 }))
        },
        hospitalityAuditEvent: { count: vi.fn(async () => db.failures) },
        $executeRaw: vi.fn(async () => 0),
        $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(client))
    };
    return { Prisma: {}, prisma: client };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const clock = await import("@polaris-app/hospitality/src/lib/clock");

const device = { id: DEVICE, name: "Bar till", device: true, venueId: VENUE, role: "pos" as const };
const manager = { id: "0196f1d2-0000-7000-8000-0000000000e1", name: "Marta" };
const NOW = Date.UTC(2026, 10, 30, 9, 0);

const input = (extra: Record<string, unknown> = {}) => ({ id: CLOCKING, venueId: null, staffId: ANA, kind: "in" as const, ...extra });

beforeEach(() => {
    db.venues = [
        { id: VENUE, name: "Bar Sol", businessName: "", taxId: "", country: "ES", timeZone: "", clockWeeklyMinutes: null, staffMode: "none" },
        { id: OTHER_VENUE, name: "Other", businessName: "", taxId: "", country: "ES", timeZone: "", clockWeeklyMinutes: null, staffMode: "none" }
    ];
    db.staff = [
        { id: ANA, venueId: VENUE, name: "Ana", pinHash: "h:4826", active: true, weeklyMinutes: null },
        { id: LUIS, venueId: VENUE, name: "Luis", pinHash: null, active: true, weeklyMinutes: null }
    ];
    db.events = [];
    db.amendments = [];
    db.tags = [];
    db.failures = 0;
    db.audit.mockClear();
    db.created.mockClear();
    db.amended.mockClear();
    db.eventUpdate.mockClear();
    db.eventDelete.mockClear();
});

describe("hospitality clock: who may clock", () => {
    it("asks a person with a PIN for it, and counts a wrong one as a guess", async () => {
        await expect(clock.clock(input(), device, NOW)).rejects.toThrow("clock.pinNeeded");
        await expect(clock.clock(input({ pin: "1111" }), device, NOW)).rejects.toThrow("staff.wrongPin");
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), device, expect.objectContaining({ kind: "approval.fail" }));
        expect(db.created).not.toHaveBeenCalled();
        const done = await clock.clock(input({ pin: "4826" }), device, NOW);
        expect(done).toMatchObject({ name: "Ana", kind: "in", verified: true, replayed: false });
        expect(db.created).toHaveBeenCalledWith(expect.objectContaining({ method: "pin", deviceId: DEVICE, venueId: VENUE, at: new Date(NOW) }));
    });

    it("stops after five wrong PINs in ten minutes", async () => {
        db.failures = 5;
        await expect(clock.clock(input({ pin: "4826" }), device, NOW)).rejects.toThrow("approval.locked");
    });

    it("lets a person without a PIN tap their name", async () => {
        const done = await clock.clock(input({ staffId: LUIS }), device, NOW);
        expect(done.verified).toBe(true);
        expect(db.created).toHaveBeenCalledWith(expect.objectContaining({ method: "tap", staffName: "Luis" }));
    });

    it("refuses what makes no sense from where the person stands", async () => {
        await expect(clock.clock(input({ staffId: LUIS, kind: "out" }), device, NOW)).rejects.toThrow("clock.refused.notIn");
        await clock.clock(input({ staffId: LUIS }), device, NOW);
        await expect(clock.clock(input({ id: "0196f1d2-0000-7000-8000-0000000000c2", staffId: LUIS }), device, NOW + 60_000)).rejects.toThrow("clock.refused.alreadyIn");
    });
});

describe("hospitality clock: offline replay", () => {
    it("stores a replayed clocking once, at the time it was pressed, and answers it again unchanged", async () => {
        const pressed = NOW - 40 * 60_000;
        const first = await clock.clock(input({ staffId: LUIS, deviceAt: pressed, offlineAt: pressed }), device, NOW);
        expect(first.at).toBe(new Date(pressed).toISOString());
        expect(db.created).toHaveBeenCalledWith(expect.objectContaining({ at: new Date(pressed), deviceAt: new Date(pressed), receivedAt: new Date(NOW) }));
        const again = await clock.clock(input({ staffId: LUIS, deviceAt: pressed, offlineAt: pressed }), device, NOW + 5_000);
        expect(again).toMatchObject({ id: CLOCKING, replayed: true });
        expect(db.created).toHaveBeenCalledTimes(1);
    });

    it("keeps a clocking whose PIN was lost with the tab, marked unverified", async () => {
        const done = await clock.clock(input({ offlineAt: NOW - 60_000 }), device, NOW);
        expect(done.verified).toBe(false);
        expect(db.created).toHaveBeenCalledWith(expect.objectContaining({ method: "offline", verified: false }));
    });
});

describe("hospitality clock: venues", () => {
    it("keeps a device to its own venue, whatever venue it names", async () => {
        db.staff.push({ id: "0196f1d2-0000-7000-8000-0000000000b9", venueId: OTHER_VENUE, name: "Pepe", pinHash: null, active: true });
        await expect(clock.clock(input({ venueId: OTHER_VENUE, staffId: "0196f1d2-0000-7000-8000-0000000000b9" }), device, NOW)).rejects.toThrow("staff.gone");
        expect(db.created).not.toHaveBeenCalled();
    });

    it("does not answer a replayed id that belongs to another venue", async () => {
        db.events.push({ id: CLOCKING, venueId: OTHER_VENUE, staffId: "x", staffName: "Pepe", kind: "in", at: new Date(NOW), verified: true });
        await expect(clock.clock(input({ staffId: LUIS }), device, NOW)).rejects.toThrow("orders.gone");
    });

    it("refuses a tag that is not linked here, and clocks the one that is", async () => {
        await expect(clock.clockByTag({ id: CLOCKING, venueId: null, serial: "04:a2:3b:11" }, device, NOW)).rejects.toThrow("clock.unknownTag");
        db.tags.push({ venueId: VENUE, staffId: ANA, hash: clock.tagHash(VENUE, "04:A2:3B:11") });
        const done = await clock.clockByTag({ id: CLOCKING, venueId: null, serial: "04:a2:3b:11" }, device, NOW);
        expect(done).toMatchObject({ name: "Ana", kind: "in" });
        expect(db.created).toHaveBeenCalledWith(expect.objectContaining({ method: "nfc" }));
        expect(clock.tagHash(OTHER_VENUE, "04:a2:3b:11")).not.toBe(clock.tagHash(VENUE, "04:a2:3b:11"));
    });
});

describe("hospitality clock: corrections are append-only", () => {
    it("stores a correction beside the clocking with its reason and author, and never touches the clocking", async () => {
        db.events.push({ id: CLOCKING, venueId: VENUE, staffId: LUIS, staffName: "Luis", kind: "in", at: new Date(NOW - 3_600_000), verified: true });
        await clock.amend({ venueId: VENUE, staffId: LUIS, action: "move", targetId: CLOCKING, at: new Date(NOW - 7_200_000).toISOString(), reason: "Started earlier" }, manager, NOW);
        await clock.amend({ venueId: VENUE, staffId: LUIS, action: "void", targetId: CLOCKING, reason: "Clocked by mistake" }, manager, NOW);
        await clock.amend({ venueId: VENUE, staffId: LUIS, action: "add", kind: "out", at: new Date(NOW - 60_000).toISOString(), reason: "Forgot to clock out" }, manager, NOW);
        expect(db.amended).toHaveBeenNthCalledWith(1, expect.objectContaining({ action: "move", targetId: CLOCKING, reason: "Started earlier", authorName: "Marta", authorId: manager.id }));
        // A void is filed at the time of what it takes away.
        expect(db.amended).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: "void", at: new Date(NOW - 3_600_000) }));
        expect(db.amended).toHaveBeenNthCalledWith(3, expect.objectContaining({ action: "add", kind: "out", targetId: null }));
        expect(db.audit).toHaveBeenCalledTimes(3);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "clock.amend", subjectId: LUIS }));
        expect(db.eventUpdate).not.toHaveBeenCalled();
        expect(db.eventDelete).not.toHaveBeenCalled();
        expect(db.events[0]!.at).toEqual(new Date(NOW - 3_600_000));
    });

    it("refuses a correction of a clocking of another venue or in the future", async () => {
        db.events.push({ id: CLOCKING, venueId: OTHER_VENUE, staffId: LUIS, kind: "in", at: new Date(NOW), verified: true });
        await expect(clock.amend({ venueId: VENUE, staffId: LUIS, action: "void", targetId: CLOCKING, reason: "nope" }, manager, NOW)).rejects.toThrow("clock.gone");
        await expect(clock.amend({ venueId: VENUE, staffId: LUIS, action: "add", kind: "out", at: new Date(NOW + 3_600_000).toISOString(), reason: "later" }, manager, NOW)).rejects.toThrow("clock.future");
        expect(db.amended).not.toHaveBeenCalled();
    });

    it("keeps a removed person's records and lets a manager correct them", async () => {
        db.staff[1]!.active = false;
        await expect(clock.clock(input({ staffId: LUIS }), device, NOW)).rejects.toThrow("staff.gone");
        await clock.amend({ venueId: VENUE, staffId: LUIS, action: "add", kind: "in", at: new Date(NOW - 3_600_000).toISOString(), reason: "Paper sheet" }, manager, NOW);
        expect(db.amended).toHaveBeenCalledTimes(1);
    });
});

describe("hospitality clock: reading the hours", () => {
    it("lets a person read their own month only with their PIN", async () => {
        await expect(clock.readMyClock({ venueId: null, staffId: LUIS, pin: "4826", month: "2026-11" }, device, NOW)).rejects.toThrow("clock.pinToRead");
        await expect(clock.readMyClock({ venueId: null, staffId: ANA, pin: "0000", month: "2026-11" }, device, NOW)).rejects.toThrow("staff.wrongPin");
        db.events.push(
            { id: "e1", venueId: VENUE, staffId: ANA, staffName: "Ana", kind: "in", at: new Date(Date.UTC(2026, 10, 2, 8)), verified: true },
            { id: "e2", venueId: VENUE, staffId: ANA, staffName: "Ana", kind: "out", at: new Date(Date.UTC(2026, 10, 2, 16)), verified: true }
        );
        const month = await clock.readMyClock({ venueId: null, staffId: ANA, pin: "4826", month: "2026-11" }, device, NOW);
        expect(month).toMatchObject({ name: "Ana", workedMs: 8 * 3_600_000, daysWorked: 1, weeklyMinutes: 2400 });
    });

    it("shows who is on shift now, and who forgot to clock out", async () => {
        db.events.push(
            { id: "e1", venueId: VENUE, staffId: ANA, staffName: "Ana", kind: "in", at: new Date(NOW - 2 * 3_600_000), verified: true },
            { id: "e2", venueId: VENUE, staffId: LUIS, staffName: "Luis", kind: "in", at: new Date(NOW - 20 * 3_600_000), verified: true }
        );
        const board = await clock.readClockBoard(device, null, NOW);
        expect(board.people.map((p) => [p.name, p.state, p.forgot])).toEqual([
            ["Ana", "working", false],
            ["Luis", "off", true]
        ]);
    });
});
