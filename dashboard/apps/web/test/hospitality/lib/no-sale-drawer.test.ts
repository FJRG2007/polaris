/**
 * The cash drawer opened by hand ("no sale") and on cash in or out: the reason
 * and who did it go into the audit log before the kick, a retry records once
 * and opens once (the kick is keyed by the till's id), the kick goes to the
 * venue's till printer only, and a cash move that lands late from the offline
 * queue is recorded without springing the drawer open.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const OTHER = "0196f1d2-0000-7000-8000-0000000000a2";
const P1 = "0196f1d2-0000-7000-8000-0000000000b1";
const ID = "0196f1d2-0000-7000-8000-0000000000e1";

const db = vi.hoisted(() => ({
    printers: null as unknown,
    shift: { id: "s1", venueId: "", float: 0 } as null | { id: string; venueId: string; float: number },
    audits: [] as Array<{ kind: string; subjectId?: string | null; shiftId?: string | null; payload?: Record<string, unknown> }>,
    moves: new Set<string>(),
    openDrawer: vi.fn(async (..._args: unknown[]): Promise<{ ok: true; jobId: string; created: boolean } | { ok: false; reason: "missing" | "busy" }> => ({ ok: true, jobId: "j", created: true }))
}));

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityVenue: { findUniqueOrThrow: vi.fn(async () => ({ printers: db.printers })) },
        hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })), findFirst: vi.fn(async () => db.shift) },
        hospitalityAuditEvent: {
            findFirst: vi.fn(async ({ where }: { where: { kind: string; subjectId: string } }) => db.audits.find((a) => a.kind === where.kind && a.subjectId === where.subjectId) ?? null)
        },
        hospitalityCashMove: {
            createMany: vi.fn(async ({ data }: { data: Array<{ id: string }> }) => {
                const id = data[0]!.id;
                if (db.moves.has(id)) return { count: 0 };
                db.moves.add(id);
                return { count: 1 };
            })
        },
        $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(client))
    };
    return { Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} }, prisma: client };
});
vi.mock("@polaris/app-host", () => ({ host: { receiptPrinters: { openDrawer: db.openDrawer } } }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({
    ...(await load<object>()),
    audit: vi.fn(async (_tx: unknown, _actor: unknown, entry: (typeof db.audits)[number]) => void db.audits.push(entry))
}));

const till = await import("@polaris-app/hospitality/src/lib/till");
const { kickDrawer } = await import("@polaris-app/hospitality/src/lib/printing");
const { noSaleInput, cashMoveInput } = await import("@polaris-app/hospitality/src/model/till-schemas");
const { kicksDrawerNow, DRAWER_KICK_WINDOW_MS } = await import("@polaris-app/hospitality/src/model/cash");

const manager = { id: "0196f1d2-0000-7000-8000-0000000000d1", name: "Marta" };

beforeEach(() => {
    db.printers = { till: P1 };
    db.shift = { id: "s1", venueId: VENUE, float: 0 };
    db.audits = [];
    db.moves = new Set();
    db.openDrawer.mockClear();
});

describe("kickDrawer", () => {
    it("opens the drawer on the till printer under the caller's key", async () => {
        await expect(kickDrawer(VENUE, "drawer:x")).resolves.toBe("printed");
        expect(db.openDrawer).toHaveBeenCalledWith(P1, "drawer:x");
    });

    it("says so when the venue has no till printer, and sends nothing", async () => {
        db.printers = { stations: { kitchen: P1 } };
        await expect(kickDrawer(VENUE, "drawer:x")).resolves.toBe("noPrinter");
        expect(db.openDrawer).not.toHaveBeenCalled();
    });

    it("passes on a printer whose queue is full", async () => {
        db.openDrawer.mockResolvedValueOnce({ ok: false, reason: "busy" });
        await expect(kickDrawer(VENUE, "drawer:x")).resolves.toBe("busy");
    });
});

describe("no sale", () => {
    it("needs a reason", () => {
        expect(noSaleInput.safeParse({ id: ID, venueId: VENUE, reason: "  " }).success).toBe(false);
        expect(noSaleInput.safeParse({ id: ID, venueId: VENUE }).success).toBe(false);
    });

    it("records the reason in the audit log, then opens the drawer", async () => {
        await expect(till.openDrawerNoSale({ id: ID, venueId: VENUE, reason: "Change for a customer" }, manager)).resolves.toEqual({ drawer: "printed" });
        expect(db.audits).toEqual([{ venueId: VENUE, shiftId: "s1", subjectId: ID, kind: "drawer.open", payload: { reason: "Change for a customer" } }]);
        expect(db.openDrawer).toHaveBeenCalledWith(P1, `drawer:${ID}`);
    });

    it("records a retry once, and keys its kick the same so the drawer opens once", async () => {
        await till.openDrawerNoSale({ id: ID, venueId: VENUE, reason: "Check a note" }, manager);
        await till.openDrawerNoSale({ id: ID, venueId: VENUE, reason: "Check a note" }, manager);
        expect(db.audits).toHaveLength(1);
        expect(db.openDrawer.mock.calls.map((c) => c[1])).toEqual([`drawer:${ID}`, `drawer:${ID}`]);
    });

    it("is recorded with the till closed too, belonging to no shift", async () => {
        db.shift = null;
        await till.openDrawerNoSale({ id: ID, venueId: VENUE, reason: "Count the cash" }, manager);
        expect(db.audits[0]).toMatchObject({ shiftId: null, kind: "drawer.open" });
    });

    it("never opens another venue's drawer", async () => {
        await expect(till.openDrawerNoSale({ id: ID, venueId: OTHER, reason: "x" }, { ...manager, device: true, venueId: VENUE })).rejects.toThrow();
        expect(db.audits).toEqual([]);
        expect(db.openDrawer).not.toHaveBeenCalled();
    });
});

describe("cash in or out opens the drawer", () => {
    const move = (madeAt?: number) => cashMoveInput.parse({ id: ID, venueId: VENUE, kind: "out", amount: 500, reason: "Bread", madeAt });

    it("when sent as it is made", async () => {
        await expect(till.moveCash(move(Date.now()), manager)).resolves.toEqual({ drawer: "printed" });
        expect(db.openDrawer).toHaveBeenCalledWith(P1, `cash:${ID}`);
        expect(db.audits[0]).toMatchObject({ kind: "cash.move", subjectId: ID });
    });

    it("not when it lands late from the offline queue, or from a till that does not say when", async () => {
        await expect(till.moveCash(move(Date.now() - DRAWER_KICK_WINDOW_MS - 60_000), manager)).resolves.toEqual({ drawer: null });
        db.moves = new Set();
        await expect(till.moveCash(move(), manager)).resolves.toEqual({ drawer: null });
        expect(db.openDrawer).not.toHaveBeenCalled();
    });

    it("not again on a replay of a move already stored", async () => {
        await till.moveCash(move(Date.now()), manager);
        await expect(till.moveCash(move(Date.now()), manager)).resolves.toEqual({ drawer: null });
        expect(db.openDrawer).toHaveBeenCalledOnce();
    });

    it("a printer that fails never fails the move", async () => {
        db.openDrawer.mockRejectedValueOnce(new Error("socket"));
        await expect(till.moveCash(move(Date.now()), manager)).resolves.toEqual({ drawer: null });
        expect(db.moves.has(ID)).toBe(true);
    });
});

describe("kicksDrawerNow", () => {
    it("takes a move made within the window either side of the server's clock", () => {
        const now = 1_000_000_000;
        expect(kicksDrawerNow(now - 5_000, now)).toBe(true);
        expect(kicksDrawerNow(now + 30_000, now)).toBe(true);
        expect(kicksDrawerNow(now - DRAWER_KICK_WINDOW_MS - 1, now)).toBe(false);
        expect(kicksDrawerNow(undefined, now)).toBe(false);
    });
});
