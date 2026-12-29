/**
 * Self-order on the server: a table's link takes orders only while its venue
 * has the digital menu and ordering from the table on (anything else answers
 * "gone", which the route turns into 404); every round is priced here from the
 * menu, never from the phone, and a dish sold out since the phone read the
 * menu is named while nothing is stored; the phone's round id makes a resend
 * store nothing twice, and another phone's id reaches nothing; a table holds a
 * few rounds waiting at most. Accepting adds exactly the round's lines and
 * fires only those through the waiter's Send path (`addLines`, `fireLines`,
 * the station printers), once however many waiters tap it; a failure puts it
 * back to waiting. Rejecting keeps the reason and closes a check the round
 * opened and nothing used. A phone reads only its own rounds, a device of
 * another venue reaches none, and a call is one per table and kind.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SUN = "0196f1d2-0000-7000-8000-0000000000a1";
const MOON = "0196f1d2-0000-7000-8000-0000000000a2";
const T1 = "0196f1d2-0000-7000-8000-0000000000b1";
const T2 = "0196f1d2-0000-7000-8000-0000000000b2";
const BRAVAS = "0196f1d2-0000-7000-8000-0000000000c1";
const PULPO = "0196f1d2-0000-7000-8000-0000000000c2";
const BURGER = "0196f1d2-0000-7000-8000-0000000000c3";
const TOKEN1 = "t1t1t1t1t1t1t1t1t1t1t1t1";
const TOKEN2 = "t2t2t2t2t2t2t2t2t2t2t2t2";
const PHONE = "phone-aaaaaaaaaaaaaaaa";
const OTHER_PHONE = "phone-bbbbbbbbbbbbbbbb";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    venues: [] as Row[],
    tables: [] as Row[],
    products: [] as Row[],
    overrides: [] as Row[],
    rounds: [] as Row[],
    calls: [] as Row[],
    orders: [] as Row[],
    lines: [] as Row[],
    audit: vi.fn(async () => undefined),
    publish: vi.fn(),
    openOrder: vi.fn(),
    addLines: vi.fn(),
    fireLines: vi.fn(),
    printKitchen: vi.fn(async (..._args: unknown[]) => ({ kitchen: "printed" })),
    messages: [] as Row[],
    seq: 0
}));

function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, want]) => {
        if (key === "OR") return (want as Row[]).some((w) => matches(row, w));
        const have = row[key];
        if (want && typeof want === "object" && !(want instanceof Date)) {
            const w = want as Row;
            if ("in" in w) return (w.in as unknown[]).includes(have);
            if ("gte" in w) return (have as Date) >= (w.gte as Date);
            if ("not" in w) return have !== w.not;
            if ("venueId" in w && key === "room") return true;
            return false;
        }
        return (have ?? null) === want;
    });
}

function table(rows: () => Row[]) {
    return {
        findUnique: vi.fn(async ({ where }: { where: Row }) => {
            const row = rows().find((r) => matches(r, where));
            return row ? { ...row } : null;
        }),
        findFirst: vi.fn(async ({ where }: { where: Row }) => {
            const row = rows().find((r) => matches(r, where));
            return row ? { ...row } : null;
        }),
        findMany: vi.fn(async ({ where }: { where?: Row } = {}) => rows().filter((r) => matches(r, where ?? {})).map((r) => ({ ...r }))),
        count: vi.fn(async ({ where }: { where: Row }) => rows().filter((r) => matches(r, where)).length),
        updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
            const hit = rows().filter((r) => matches(r, where));
            for (const r of hit) Object.assign(r, data);
            return { count: hit.length };
        }),
        update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
            const row = rows().find((r) => matches(r, where));
            if (row) Object.assign(row, data);
            return row;
        }),
        create: vi.fn(async ({ data }: { data: Row }) => {
            const row = { id: `00000000-0000-7000-8000-${String(++db.seq).padStart(12, "0")}`, createdAt: new Date(), doneAt: null, ...data };
            rows().push(row);
            return row;
        }),
        createMany: vi.fn(async ({ data }: { data: Row[] }) => {
            let count = 0;
            for (const d of data) {
                if (rows().some((r) => r.id === d.id)) continue;
                rows().push({ status: "pending", reason: "", createdAt: new Date(), decidedAt: null, decidedByName: "", ...d });
                count += 1;
            }
            return { count };
        }),
        deleteMany: vi.fn(async ({ where }: { where: Row }) => {
            const hit = rows().filter((r) => matches(r, where));
            for (const r of hit) rows().splice(rows().indexOf(r), 1);
            return { count: hit.length };
        })
    };
}

vi.mock("@polaris/db", () => {
    const prisma: Row = {
        hospitalityVenue: table(() => db.venues),
        hospitalityTable: {
            ...table(() => db.tables),
            findUnique: vi.fn(async ({ where }: { where: { orderToken?: string; id?: string } }) => {
                const row = db.tables.find((r) => (where.orderToken ? r.orderToken === where.orderToken : r.id === where.id));
                return row ? { ...row, room: { venueId: row.venueId } } : null;
            })
        },
        hospitalityRoom: { findMany: vi.fn(async () => []) },
        hospitalityCategory: { findMany: vi.fn(async () => [{ id: "c1", name: "Tapas", color: "amber", imageUrl: null, translations: null }]) },
        hospitalityProduct: table(() => db.products),
        hospitalityPriceOverride: table(() => db.overrides),
        hospitalityGuestRound: table(() => db.rounds),
        hospitalityGuestCall: table(() => db.calls),
        hospitalityOrder: table(() => db.orders),
        hospitalityOrderLine: table(() => db.lines),
        hospitalityPayment: { count: vi.fn(async () => 0) },
        hospitalityStationMessage: table(() => db.messages)
    };
    prisma.$transaction = vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(prisma));
    return { prisma, Prisma: {} };
});
vi.mock("@polaris/app-host", () => ({ host: { domainService: { appBaseUrl: vi.fn(async () => "https://polaris.example.test") } } }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string, values?: { place?: string }) => `${key} ${values?.place ?? ""}` }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/orders", () => ({ openOrder: db.openOrder, addLines: db.addLines, fireLines: db.fireLines }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({ printKitchen: db.printKitchen, quietly: async (_what: string, run: () => Promise<unknown>) => run() }));
// The outbox has its own tests (print-outbox.test): here it just prints what was fired.
vi.mock("@polaris-app/hospitality/src/lib/print-outbox", () => ({
    printNow: async (orderId: string) => db.printKitchen(orderId)
}));
vi.mock("@polaris-app/hospitality/src/lib/public-menu", () => ({ guestPicture: () => null }));
vi.mock("@polaris-app/hospitality/src/lib/pricing", async () => {
    const { areaItem } = await import("@polaris-app/hospitality/src/model/area-menu");
    return {
        areaOfTable: vi.fn(async () => null),
        repriceOrder: vi.fn(async () => undefined),
        itemsInArea: vi.fn(async (_db: unknown, venueId: string, area: null, products: Array<{ id: string; price: number; available: boolean; areaId: string | null }>) => {
            const own = new Map(db.overrides.filter((o) => o.venueId === venueId).map((o) => [o.productId as string, o]));
            return new Map(products.map((p) => [p.id, areaItem(p, area, (own.get(p.id) as { price: number | null; available: boolean } | undefined) ?? null, null)]));
        })
    };
});

const lib = await import("@polaris-app/hospitality/src/lib/self-order");

const waiter = { id: "u1", name: "Marta" };

function venue(id: string, over: Row = {}): Row {
    return { id, name: id === SUN ? "Bar Sol" : "Bar Luna", currency: "EUR", country: "ES", timeZone: "", menuSlug: `${id.slice(-2)}slugslugslugslugslugsl`, menuEnabled: true, selfOrderEnabled: true, selfOrderApproval: true, ...over };
}

function round(id: string, lines: Array<{ productId: string; quantity?: number; modifierIds?: string[]; note?: string }>, name = "") {
    return { id, name, lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity ?? 1, modifierIds: l.modifierIds ?? [], note: l.note ?? "" })) };
}

const R1 = "0196f1d2-0000-7000-8000-0000000000e1";
const R2 = "0196f1d2-0000-7000-8000-0000000000e2";
const R3 = "0196f1d2-0000-7000-8000-0000000000e3";
const R4 = "0196f1d2-0000-7000-8000-0000000000e4";

beforeEach(() => {
    db.venues = [venue(SUN), venue(MOON)];
    db.tables = [
        { id: T1, name: "4", venueId: SUN, orderToken: TOKEN1 },
        { id: T2, name: "9", venueId: MOON, orderToken: TOKEN2 }
    ];
    db.products = [
        { id: BRAVAS, name: "Bravas", price: 550, available: true, openPrice: false, areaId: null, schedule: null, modifiers: null, categoryId: "c1", category: { schedule: null }, description: "", imageUrl: null, allergens: [], translations: null },
        { id: PULPO, name: "Pulpo", price: 1450, available: true, openPrice: false, areaId: null, schedule: null, modifiers: null, categoryId: "c1", category: { schedule: null }, description: "", imageUrl: null, allergens: [], translations: null },
        {
            id: BURGER,
            name: "Burger",
            price: 1200,
            available: true,
            openPrice: false,
            areaId: null,
            schedule: null,
            categoryId: "c1",
            // The category the query selects with it: its hours (none here).
            category: { schedule: null },
            description: "",
            imageUrl: null,
            allergens: [],
            translations: null,
            modifiers: [{ id: "g1", name: "Point", min: 1, max: 1, options: [{ id: "rare", name: "Rare", price: 0 }, { id: "done", name: "Well done", price: 0 }] }, { id: "g2", name: "Extras", min: 0, max: 2, options: [{ id: "egg", name: "Egg", price: 150 }] }]
        }
    ];
    db.overrides = [];
    db.rounds = [];
    db.calls = [];
    db.messages = [];
    db.orders = [];
    db.lines = [];
    db.seq = 0;
    for (const fn of [db.audit, db.publish, db.printKitchen]) fn.mockClear();
    db.openOrder.mockReset();
    db.openOrder.mockImplementation(async (input: { id: string; venueId: string; tableId: string | null }) => {
        const open = db.orders.find((o) => o.tableId === input.tableId && input.tableId && (o.status === "open" || o.status === "billed"));
        if (open) return open.id;
        db.orders.push({ id: input.id, venueId: input.venueId, tableId: input.tableId, status: "open", pickupNo: input.tableId ? null : 7 });
        return input.id;
    });
    db.addLines.mockReset();
    db.addLines.mockImplementation(async (input: { orderId: string; lines: Array<{ id: string }> }) => {
        for (const l of input.lines) if (!db.lines.some((x) => x.id === l.id)) db.lines.push({ id: l.id, orderId: input.orderId, status: "pending" });
    });
    db.fireLines.mockReset();
    db.fireLines.mockImplementation(async (_orderId: string, _course: null, _actor: unknown, _hold: boolean, only: string[]) => {
        const fired = db.lines.filter((l) => only.includes(l.id as string) && l.status === "pending");
        for (const l of fired) l.status = "sent";
        return fired.map((l) => l.id);
    });
    lib.forgetOrderMenus();
});

describe("a round from a table's QR", () => {
    it("is priced from the menu, never from the phone, and opens the table's check", async () => {
        db.overrides = [{ venueId: SUN, productId: BRAVAS, price: 600, available: true }];
        const answer = await lib.submitTableRound(TOKEN1, PHONE, { ...round(R1, [{ productId: BRAVAS, quantity: 2 }, { productId: BURGER, modifierIds: ["rare", "egg"], note: "no onion" }], "Ana"), price: 1 } as never);
        expect(answer).toMatchObject({ ok: true, round: { state: "received", total: 2 * 600 + 1200 + 150 } });
        const stored = db.rounds[0]!;
        expect(stored).toMatchObject({ venueId: SUN, tableId: T1, phoneId: PHONE, name: "Ana", status: "pending", openedOrder: true });
        expect((stored.lines as Array<Row>).map((l) => [l.name, l.unitPrice, l.quantity, l.note])).toEqual([["Bravas", 600, 2, ""], ["Burger", 1200, 1, "no onion"]]);
        expect(db.orders).toHaveLength(1);
        expect(db.orders[0]).toMatchObject({ tableId: T1, venueId: SUN });
        // With a waiter's OK asked, nothing reached the kitchen yet.
        expect(db.addLines).not.toHaveBeenCalled();
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ venueId: SUN, topic: "orders" }));
    });

    it("goes straight to the kitchen through the Send path when the venue asks no OK", async () => {
        db.venues[0]!.selfOrderApproval = false;
        const answer = await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: PULPO }]));
        expect(answer).toMatchObject({ ok: true, round: { state: "kitchen" } });
        const lineIds = (db.rounds[0]!.lines as Array<{ id: string }>).map((l) => l.id);
        expect(db.addLines).toHaveBeenCalledWith({ orderId: db.orders[0]!.id, lines: [expect.objectContaining({ id: lineIds[0], productId: PULPO, quantity: 1, course: 0 })] }, expect.objectContaining({ device: true, venueId: SUN }));
        expect(db.fireLines).toHaveBeenCalledWith(db.orders[0]!.id, null, expect.anything(), false, lineIds);
        expect(db.printKitchen).toHaveBeenCalledWith(db.orders[0]!.id);
    });

    it("names a dish sold out since the menu was read, and stores nothing", async () => {
        db.overrides = [{ venueId: SUN, productId: PULPO, price: null, available: false }];
        const answer = await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }, { productId: PULPO }]));
        expect(answer).toEqual({ ok: false, error: "soldOut", soldOut: [PULPO], unavailable: [], invalid: [] });
        expect(db.rounds).toHaveLength(0);
        expect(db.orders).toHaveLength(0);
        // The rest goes once the sold-out dish is off.
        expect(await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]))).toMatchObject({ ok: true });
    });

    it("refuses a missing required choice and a dish not sold at a table now", async () => {
        db.products[1]!.schedule = { days: [], from: null, to: null, channels: ["takeaway"] };
        const answer = await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BURGER }, { productId: PULPO }]));
        expect(answer).toEqual({ ok: false, error: "soldOut", soldOut: [], unavailable: [PULPO], invalid: [BURGER] });
    });

    it("stores a resent round once, and another phone's copy of its id reaches nothing", async () => {
        const first = await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        const again = await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }, { productId: PULPO }]));
        expect(again).toEqual(first);
        expect(db.rounds).toHaveLength(1);
        expect(db.openOrder).toHaveBeenCalledTimes(1);
        expect(await lib.submitTableRound(TOKEN1, OTHER_PHONE, round(R1, [{ productId: BRAVAS }]))).toEqual({ ok: false, error: "gone" });
    });

    it("holds a few rounds waiting per table at most, and a second round joins the table's check", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        await lib.submitTableRound(TOKEN1, OTHER_PHONE, round(R2, [{ productId: BRAVAS }]));
        await lib.submitTableRound(TOKEN1, PHONE, round(R3, [{ productId: BRAVAS }]));
        expect(await lib.submitTableRound(TOKEN1, PHONE, round(R4, [{ productId: BRAVAS }]))).toEqual({ ok: false, error: "busy" });
        expect(db.orders).toHaveLength(1);
        expect(db.rounds.map((r) => r.openedOrder)).toEqual([true, false, false]);
    });

    it("answers gone with the venue's ordering or menu off, an unknown token or a malformed phone id", async () => {
        db.venues[0]!.selfOrderEnabled = false;
        expect(await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]))).toEqual({ ok: false, error: "gone" });
        expect(await lib.readTableMenu(TOKEN1)).toBeNull();
        db.venues[0]!.selfOrderEnabled = true;
        db.venues[0]!.menuEnabled = false;
        expect(await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]))).toEqual({ ok: false, error: "gone" });
        expect(await lib.readTablePage(TOKEN1)).toBeNull();
        db.venues[0]!.menuEnabled = true;
        expect(await lib.submitTableRound("x".repeat(24), PHONE, round(R1, [{ productId: BRAVAS }]))).toEqual({ ok: false, error: "gone" });
        expect(await lib.submitTableRound("../../etc", PHONE, round(R1, [{ productId: BRAVAS }]))).toEqual({ ok: false, error: "gone" });
        expect(await lib.submitTableRound(TOKEN1, "short", round(R1, [{ productId: BRAVAS }]))).toEqual({ ok: false, error: "gone" });
        expect(db.rounds).toHaveLength(0);
    });

    it("shows the menu to read when ordering is off, and the ordering menu with choices when on", async () => {
        db.venues[0]!.selfOrderEnabled = false;
        expect(await lib.readTablePage(TOKEN1)).toMatchObject({ ordering: false, tableName: "4", venueName: "Bar Sol" });
        db.venues[0]!.selfOrderEnabled = true;
        lib.forgetOrderMenus();
        const page = await lib.readTablePage(TOKEN1);
        expect(page?.ordering).toBe(true);
        expect(page?.menu.products.find((p) => p.id === BURGER)?.groups?.[0]?.options.map((o) => o.id)).toEqual(["rare", "done"]);
        expect(page?.menu.products.every((p) => p.orderable)).toBe(true);
    });
});

describe("a waiter's answer", () => {
    it("adds and fires exactly the round's lines, once however many tap Accept", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS, quantity: 2 }]));
        db.lines.push({ id: "waiter-draft", orderId: db.orders[0]!.id, status: "pending" });
        const first = await lib.acceptGuestRound(R1, waiter);
        const second = await lib.acceptGuestRound(R1, waiter);
        expect(first.fired).toHaveLength(1);
        expect(second.fired).toEqual([]);
        expect(db.addLines).toHaveBeenCalledTimes(1);
        expect(db.fireLines).toHaveBeenCalledTimes(1);
        // The waiter's own line not sent yet stays theirs to send.
        expect(db.lines.find((l) => l.id === "waiter-draft")?.status).toBe("pending");
        expect(db.rounds[0]).toMatchObject({ status: "accepted", decidedByName: "Marta" });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({ kind: "guest.round.accept", subjectId: R1 }));
        const status = await lib.readTableStatus(TOKEN1, PHONE);
        expect(status?.rounds[0]?.state).toBe("kitchen");
    });

    it("puts the round back to waiting when a dish ran out before the OK", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        db.addLines.mockImplementationOnce(async () => {
            throw new Error("sold out");
        });
        await expect(lib.acceptGuestRound(R1, waiter)).rejects.toThrow("sold out");
        expect(db.rounds[0]).toMatchObject({ status: "pending", decidedByName: "" });
        expect(db.fireLines).not.toHaveBeenCalled();
    });

    it("rejects with the reason the guest reads, and frees a table the round opened", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        await lib.rejectGuestRound(R1, "  Kitchen closed ", waiter);
        expect(db.rounds[0]).toMatchObject({ status: "rejected", reason: "Kitchen closed" });
        expect(db.orders[0]?.status).toBe("void");
        const status = await lib.readTableStatus(TOKEN1, PHONE);
        expect(status?.rounds[0]).toMatchObject({ state: "rejected", reason: "Kitchen closed" });
        await expect(lib.acceptGuestRound(R1, waiter)).rejects.toMatchObject({ key: "selfOrder.decided" });
    });

    it("leaves the check open when the waiter already ordered on it", async () => {
        db.orders.push({ id: "0196f1d2-0000-7000-8000-0000000000f9", venueId: SUN, tableId: T1, status: "open" });
        db.lines.push({ id: "l1", orderId: "0196f1d2-0000-7000-8000-0000000000f9", status: "sent" });
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        expect(db.rounds[0]?.openedOrder).toBe(false);
        await lib.rejectGuestRound(R1, "No", waiter);
        expect(db.orders[0]?.status).toBe("open");
    });

    it("is refused to a device of another venue, as if the round did not exist", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        const moon = { id: "d1", name: "PDA", device: true, venueId: MOON };
        await expect(lib.acceptGuestRound(R1, moon)).rejects.toMatchObject({ key: "orders.gone" });
        await expect(lib.rejectGuestRound(R1, "x", moon)).rejects.toMatchObject({ key: "orders.gone" });
        expect(db.rounds[0]?.status).toBe("pending");
        expect((await lib.readGuestQueue(MOON)).rounds).toEqual([]);
        expect((await lib.readGuestQueue(SUN)).rounds).toMatchObject([{ id: R1, tableName: "4", lines: [{ name: "Bravas", quantity: 1 }] }]);
    });
});

describe("what a phone reads, and its calls", () => {
    it("reads only the rounds this phone sent", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        await lib.submitTableRound(TOKEN1, OTHER_PHONE, round(R2, [{ productId: PULPO }]));
        expect((await lib.readTableStatus(TOKEN1, PHONE))?.rounds.map((r) => r.id)).toEqual([R1]);
        expect((await lib.readTableStatus(TOKEN1, OTHER_PHONE))?.rounds.map((r) => r.id)).toEqual([R2]);
        expect(await lib.readTableStatus(TOKEN2, PHONE)).toMatchObject({ rounds: [] });
    });

    it("keeps one open call per table and kind, and the bill marks the check asked for", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: BRAVAS }]));
        expect(await lib.callFromTable(TOKEN1, PHONE, "waiter")).toBe(true);
        expect(await lib.callFromTable(TOKEN1, OTHER_PHONE, "waiter")).toBe(true);
        expect(db.calls).toHaveLength(1);
        expect(await lib.callFromTable(TOKEN1, PHONE, "bill")).toBe(true);
        expect(db.orders[0]?.status).toBe("billed");
        expect(await lib.readTableStatus(TOKEN1, PHONE)).toMatchObject({ calls: { waiter: true, bill: true } });
        const queue = await lib.readGuestQueue(SUN);
        expect(queue.calls.map((c) => c.kind)).toEqual(["waiter", "bill"]);
        await lib.closeGuestCall(queue.calls[0]!.id, waiter);
        expect(await lib.readTableStatus(TOKEN1, PHONE)).toMatchObject({ calls: { waiter: false, bill: true } });
    });

    it("takes no call from a table whose venue does not take orders from it", async () => {
        db.venues[0]!.selfOrderEnabled = false;
        expect(await lib.callFromTable(TOKEN1, PHONE, "waiter")).toBe(false);
        expect(db.calls).toHaveLength(0);
    });
});

describe("the kiosk", () => {
    const kiosk = { id: "0196f1d2-0000-7000-8000-0000000000d9", name: "Kiosk", device: true, venueId: SUN, role: "kiosk" as const };

    it("opens a takeaway with its pickup number, and reads back only its own rounds", async () => {
        const answer = await lib.submitKioskRound(kiosk, round(R1, [{ productId: BRAVAS }]));
        expect(answer).toMatchObject({ ok: true, round: { pickupNo: 7, state: "received" } });
        expect(db.openOrder).toHaveBeenCalledWith(expect.objectContaining({ tableId: null, takeaway: true, venueId: SUN }), kiosk);
        expect((await lib.readKioskRounds(kiosk, [R1])).map((r) => r.id)).toEqual([R1]);
        expect(await lib.readKioskRounds({ ...kiosk, id: "0196f1d2-0000-7000-8000-0000000000d8" }, [R1])).toEqual([]);
        expect((await lib.readGuestQueue(SUN)).rounds[0]).toMatchObject({ tableId: null, pickupNo: 7 });
    });
});

describe("a round cut off or printed for nobody", () => {
    it("is finished when the guest's phone asks again for one accepted with nothing on the check", async () => {
        db.venues[0]!.selfOrderApproval = false;
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: PULPO }]));
        db.lines = [];
        db.addLines.mockClear();
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: PULPO }]));
        expect(db.addLines).toHaveBeenCalledTimes(1);
        expect(db.lines.map((l) => l.status)).toEqual(["sent"]);
    });

    it("takes the lines an accept left unsent with it when rejected", async () => {
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: PULPO }]));
        db.fireLines.mockImplementationOnce(async () => {
            throw new Error("cut off");
        });
        await expect(lib.acceptGuestRound(R1, waiter)).rejects.toThrow("cut off");
        await lib.rejectGuestRound(R1, "Kitchen closed", waiter);
        expect(db.lines).toEqual([]);
        expect(db.orders[0]).toMatchObject({ status: "void" });
    });

    it("tells the floor when a round with no waiter has no paper", async () => {
        db.venues[0]!.selfOrderApproval = false;
        db.printKitchen.mockResolvedValueOnce({ kitchen: "noPrinter" });
        await lib.submitTableRound(TOKEN1, PHONE, round(R1, [{ productId: PULPO }]));
        expect(db.messages).toEqual([expect.objectContaining({ venueId: SUN, toStation: "floor", body: "selfOrder.notPrinted 4" })]);
    });
});

describe("a busy counter's kiosk", () => {
    it("takes the next guest's order while earlier ones still wait for an OK", async () => {
        const kiosk = { id: "dev1", name: "Kiosk", device: true, venueId: SUN };
        for (const id of [R1, R2, R3, "0196f1d2-0000-7000-8000-0000000000e4"]) expect(await lib.submitKioskRound(kiosk, round(id, [{ productId: BRAVAS }]))).toMatchObject({ ok: true });
    });
});
