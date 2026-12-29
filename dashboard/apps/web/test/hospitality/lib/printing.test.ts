/**
 * The refund slip on the till printer: printed once per refund however often
 * it is asked, a fresh copy on "Print again", nothing when no printer is
 * chosen, and never for another venue's device.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const R1 = "0196f1d2-0000-7000-8000-0000000000e1";
const P1 = "0196f1d2-0000-7000-8000-0000000000b1";

type PrintAnswer = { ok: true; jobId: string; created: boolean } | { ok: false; reason: "missing" | "busy" };

const db = vi.hoisted(() => ({
    refund: null as null | Record<string, unknown>,
    printers: null as unknown,
    printTicket: vi.fn(async (..._args: unknown[]): Promise<PrintAnswer> => ({ ok: true, jobId: "j", created: true })),
    list: vi.fn(async () => [{ id: "0196f1d2-0000-7000-8000-0000000000b1", name: "Till", address: "192.168.1.50", port: 9100, paper: "80", role: "receipt", problem: null }]),
    updated: [] as unknown[]
}));

vi.mock("@polaris/db", () => {
    const venue = {
        findUniqueOrThrow: vi.fn(async () => ({ name: "Bar", businessName: "", taxId: "", address: "", currency: "EUR", footer: "", printers: db.printers })),
        findMany: vi.fn(async () => []),
        update: vi.fn(async (args: unknown) => db.updated.push(args))
    };
    return {
        prisma: {
            hospitalityRefund: { findUnique: vi.fn(async () => db.refund) },
            hospitalityPrintRoute: {
                createMany: vi.fn(async () => ({ count: 1 })),
                findUnique: vi.fn(async () => null),
                updateMany: vi.fn(async () => ({ count: 1 })),
                deleteMany: vi.fn(async () => ({ count: 0 }))
            },
            hospitalityVenue: venue,
            $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run({ hospitalityVenue: venue }))
        }
    };
});
vi.mock("@polaris/app-host", () => ({
    host: {
        receiptPrinters: { printTicket: db.printTicket, listPrinters: db.list },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => undefined) }
    }
}));

const printing = await import("@polaris-app/hospitality/src/lib/printing");

const manager = { id: "u1", name: "Marta" };

function refundRow(): Record<string, unknown> {
    const line = (id: string, name: string, quantity: number, unitPrice: number) => ({ id, name, quantity, unitPrice, modifiers: null, discount: null, status: "served" });
    return {
        kind: "refund",
        method: "cash",
        amount: 400,
        reason: "Cold soup",
        byName: "Ana",
        approvedByName: "Marta",
        confirmation: "confirmed",
        createdAt: new Date("2026-11-28T20:00:00Z"),
        lineIds: ["l1"],
        order: { venueId: VENUE, ticketNo: "T-1", lines: [line("l1", "Soup", 1, 400), line("l2", "Beer", 2, 300)] }
    };
}

describe("printRefund", () => {
    beforeEach(() => {
        db.refund = refundRow();
        db.printers = { till: P1 };
        db.updated = [];
        db.printTicket.mockClear();
    });

    it("prints the refunded lines on the till printer, keyed by the refund", async () => {
        await expect(printing.printRefund(R1, manager, false)).resolves.toBe("printed");
        const [printer, document, labels, key] = db.printTicket.mock.calls[0] as [string, { kind: string; lines: { name: string; total: number }[] }, { total: string }, string];
        expect(printer).toBe(P1);
        expect(key).toBe(`refund:${R1}`);
        expect(document.kind).toBe("refund");
        expect(document.lines).toEqual([expect.objectContaining({ name: "Soup", total: -400 })]);
        expect(labels.total).not.toBe("");
    });

    it("prints a fresh copy when asked again", async () => {
        await printing.printRefund(R1, manager, true);
        await printing.printRefund(R1, manager, true);
        const keys = db.printTicket.mock.calls.map((c) => c[3] as string);
        expect(keys[0]).not.toBe(keys[1]);
        expect(keys[0]?.startsWith(`refund:${R1}:`)).toBe(true);
    });

    it("prints nothing and says so when the till has no printer", async () => {
        db.printers = null;
        await expect(printing.printRefund(R1, manager, false)).resolves.toBe("noPrinter");
        expect(db.printTicket).not.toHaveBeenCalled();
    });

    it("answers busy when the printer queue is full", async () => {
        db.printTicket.mockResolvedValueOnce({ ok: false, reason: "busy" });
        await expect(printing.printRefund(R1, manager, false)).resolves.toBe("busy");
    });

    it("refuses another venue's device", async () => {
        const device = { id: "d1", name: "Bar tablet", device: true, venueId: "0196f1d2-0000-7000-8000-0000000000a2" };
        await expect(printing.printRefund(R1, device, false)).rejects.toMatchObject({ key: "print.notFound" });
    });

    it("never throws from the automatic slip", async () => {
        db.printTicket.mockRejectedValueOnce(new Error("socket"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(printing.printRefundQuietly(R1, manager)).resolves.toBeNull();
        quiet.mockRestore();
    });

    it("chooses the till printer and keeps the stations", async () => {
        db.printers = { till: null, stations: { kitchen: "k" } };
        await printing.setTillPrinter(VENUE, P1);
        expect(db.updated[0]).toMatchObject({ data: { printers: { till: P1, stations: { kitchen: "k" } } } });
        await expect(printing.setTillPrinter(VENUE, "0196f1d2-0000-7000-8000-0000000000b9")).rejects.toMatchObject({ key: "print.printerGone" });
    });
});
