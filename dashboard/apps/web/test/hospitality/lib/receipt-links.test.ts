/**
 * Receipts by QR: a paid check gets one unguessable token on first ask (two
 * tills asking at once share it), an open check gets none, the printed receipt
 * carries the link, and a token opens that check's receipt and nothing else.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const OTHER_VENUE = "0196f1d2-0000-7000-8000-0000000000a2";
const O1 = "0196f1d2-0000-7000-8000-0000000000c1";
const TILL = "0196f1d2-0000-7000-8000-0000000000b1";

const db = vi.hoisted(() => ({
    order: null as null | Record<string, unknown>,
    tokenWrites: 0,
    printTicket: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, jobId: "j", created: true })),
    appBaseUrl: vi.fn(async () => "https://polaris.example.test/")
}));

vi.mock("@polaris/db", () => {
    const venue = {
        findUniqueOrThrow: vi.fn(async () => ({ name: "Bar", businessName: "Bar SL", taxId: "B00000000", address: "", currency: "EUR", footer: "", printers: { till: TILL } }))
    };
    const matches = (where: Record<string, unknown>) => {
        const order = db.order;
        if (!order) return false;
        if ("id" in where && where.id !== order.id) return false;
        if ("receiptToken" in where && where.receiptToken !== order.receiptToken) return false;
        return true;
    };
    return {
        prisma: {
            hospitalityOrder: {
                findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => (matches(where) ? db.order : null)),
                updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string; receiptToken: null }; data: { receiptToken: string } }) => {
                    const order = db.order;
                    if (!order || order.id !== where.id || order.status !== where.status || order.receiptToken !== null) return { count: 0 };
                    order.receiptToken = data.receiptToken;
                    db.tokenWrites++;
                    return { count: 1 };
                })
            },
            hospitalityTable: { findUnique: vi.fn(async () => ({ name: "Table 4" })) },
            hospitalityCategory: { findMany: vi.fn(async () => []) },
            hospitalityProduct: { findMany: vi.fn(async () => []) },
            hospitalityVenue: venue,
            hospitalityPrintRoute: {
                createMany: vi.fn(async () => ({ count: 1 })),
                findUnique: vi.fn(async () => ({ printerId: TILL })),
                deleteMany: vi.fn(async () => ({ count: 0 }))
            }
        }
    };
});
vi.mock("@polaris/app-host", () => ({
    host: {
        receiptPrinters: {
            printTicket: db.printTicket,
            listPrinters: vi.fn(async () => [{ id: TILL, name: "Till", address: "192.168.1.50", port: 9100, paper: "80", role: "receipt", problem: null }])
        },
        domainService: { appBaseUrl: db.appBaseUrl },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => undefined) }
    }
}));

const printing = await import("@polaris-app/hospitality/src/lib/printing");

const waiter = { id: "u1", name: "Ana" };

function orderRow(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: O1, venueId: VENUE, tableId: "t1", label: "", status: "paid", ticketNo: "T2026-000001", covers: 2, waiterName: "Ana", note: "", discount: null, taxIncluded: true, version: 3,
        closedAt: new Date("2026-11-28T21:00:00Z"), receiptToken: null,
        // A table's order, as the database reads one: no pickup number.
        pickupNo: null,
        lines: [{ id: "l1", name: "Paella", quantity: 2, unitPrice: 1500, taxRateBp: 1000, modifiers: null, discount: null, note: "", course: 0, station: "kitchen", status: "served" }],
        payments: [{ method: "card", amount: 3000, rounding: 0, tip: 0, tendered: null }],
        ...over
    };
}

beforeEach(() => {
    db.order = orderRow();
    db.tokenWrites = 0;
    db.printTicket.mockClear();
});

describe("receipt token", () => {
    it("is made once for a paid check: 32 url-safe characters, the same on every later ask", async () => {
        const first = await printing.receiptToken(O1);
        expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/);
        await expect(printing.receiptToken(O1)).resolves.toBe(first);
        expect(db.tokenWrites).toBe(1);
    });

    it("is refused for a check that is not paid", async () => {
        db.order = orderRow({ status: "open" });
        await expect(printing.receiptToken(O1)).rejects.toThrow();
        expect(db.order.receiptToken).toBeNull();
    });

    it("differs between checks", async () => {
        const a = await printing.receiptToken(O1);
        db.order = orderRow();
        await expect(printing.receiptToken(O1)).resolves.not.toBe(a);
    });
});

describe("receipt link", () => {
    it("points at the public receipt page on the Polaris domain", async () => {
        const link = await printing.receiptLink(O1);
        expect(link).toBe(`https://polaris.example.test/hospitality-link/r/${db.order?.receiptToken as string}`);
    });

    it("answers another venue's device as if the check did not exist", async () => {
        const device = { id: "d1", name: "Bar till", device: true, venueId: OTHER_VENUE } as never;
        await expect(printing.receiptLinkFor(O1, device)).rejects.toThrow("orders.gone");
        expect(db.tokenWrites).toBe(0);
    });

    it("is printed as the receipt's QR with a line telling the customer to scan it", async () => {
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        const doc = db.printTicket.mock.calls[0]?.[1] as { qr?: string; footer: { text: string }[] };
        expect(doc.qr).toMatch(/\/hospitality-link\/r\/[A-Za-z0-9_-]{32}$/);
        expect(doc.footer.at(-1)?.text).toBe("Scan for your receipt");
    });

    it("tells a takeaway guest the same QR says when the order is ready", async () => {
        db.order = orderRow({ pickupNo: 12 });
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        const doc = db.printTicket.mock.calls[0]?.[1] as { footer: { text: string }[] };
        expect(doc.footer.at(-1)?.text).toBe("Scan to see when your order is ready");
    });

    it("leaves the QR off, and still prints, when the link cannot be made", async () => {
        db.appBaseUrl.mockRejectedValueOnce(new Error("no domain"));
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        const doc = db.printTicket.mock.calls[0]?.[1] as { qr?: string };
        expect(doc.qr).toBeUndefined();
    });
});

describe("reading a receipt by its token", () => {
    it("lays out the paid check's receipt as the paper prints it", async () => {
        const token = await printing.receiptToken(O1);
        const blocks = await printing.readReceiptLayout(token);
        const words = JSON.stringify(blocks);
        expect(words).toContain("Paella");
        expect(words).toContain("T2026-000001");
        expect(blocks?.some((b) => b.type === "row" && b.bold)).toBe(true);
        expect(blocks?.every((b) => ["text", "row", "rule", "feed"].includes(b.type))).toBe(true);
    });

    it("answers nothing for a malformed or unknown token, without asking the database for a malformed one", async () => {
        await printing.receiptToken(O1);
        await expect(printing.readReceipt("short")).resolves.toBeNull();
        await expect(printing.readReceipt("../../../../etc/passwd-aaaaaaaaaaaa")).resolves.toBeNull();
        await expect(printing.readReceipt("A".repeat(32))).resolves.toBeNull();
    });

    it("answers nothing once the check is no longer paid (reopened to change it)", async () => {
        const token = await printing.receiptToken(O1);
        (db.order as Record<string, unknown>).status = "reopened";
        await expect(printing.readReceipt(token)).resolves.toBeNull();
    });
});
