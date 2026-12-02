/**
 * Issuing full invoices. One per check: asking again (a second till, the
 * customer's phone, a retry) answers the same invoice whatever data came with
 * it. Numbers come from the venue's own series for the year, one after the
 * other, separate per venue and from the tickets. A check that is not paid,
 * that had money given back, or of another venue's device is refused; a venue
 * missing its legal data is told what to add. The customer's own request is
 * refused once the venue's window has passed. Money given back after an
 * invoice gets a rectifying one; a check with no invoice gets none.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const OTHER = "0196f1d2-0000-7000-8000-0000000000a2";
const O1 = "0196f1d2-0000-7000-8000-0000000000c1";
const O2 = "0196f1d2-0000-7000-8000-0000000000c2";
const O3 = "0196f1d2-0000-7000-8000-0000000000c3";
const RECEIPT = "r".repeat(32);

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    orders: new Map<string, Record<string, unknown>>(),
    venues: new Map<string, Record<string, unknown>>(),
    invoices: [] as Record<string, unknown>[],
    counters: new Map<string, number>(),
    audits: [] as Record<string, unknown>[],
    printTicket: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, jobId: "j", created: true }))
}));

vi.mock("@polaris/db", () => {
    const pick = (row: Row | undefined | null) => (row ? { ...row } : null);
    const withCount = (row: Row | undefined) => (row ? { ...row, _count: { refunds: (row.refunds as number) ?? 0 } } : null);
    const matchInvoice = (where: Row) => (i: Row) => Object.entries(where).every(([k, v]) => i[k] === v);
    const client = {
        hospitalityOrder: {
            findUnique: vi.fn(async ({ where }: { where: Row }) => {
                if ("receiptToken" in where) return withCount([...db.orders.values()].find((o) => o.receiptToken === where.receiptToken));
                return withCount(db.orders.get(where.id as string));
            }),
            findUniqueOrThrow: vi.fn(async ({ where }: { where: Row }) => {
                const o = db.orders.get(where.id as string);
                if (!o) throw new Error("missing");
                return { ...o, _count: { refunds: (o.refunds as number) ?? 0 } };
            }),
            updateMany: vi.fn(async ({ where }: { where: Row }) => {
                const o = db.orders.get(where.id as string);
                if (!o || o.status !== where.status) return { count: 0 };
                o.version = (o.version as number) + 1;
                return { count: 1 };
            })
        },
        hospitalityVenue: {
            findUniqueOrThrow: vi.fn(async ({ where }: { where: Row }) => pick(db.venues.get(where.id as string))),
            findUnique: vi.fn(async ({ where }: { where: Row }) => pick(db.venues.get(where.id as string)))
        },
        hospitalityInvoice: {
            findFirst: vi.fn(async ({ where }: { where: Row }) => pick(db.invoices.find(matchInvoice(where)))),
            findMany: vi.fn(async ({ where }: { where: Row }) => db.invoices.filter((i) => ("correctsId" in where ? i.correctsId === where.correctsId : i.orderId === where.orderId)).map((i) => ({ ...i }))),
            findUnique: vi.fn(async ({ where }: { where: Row }) => pick(db.invoices.find((i) => ("token" in where ? i.token === where.token : i.id === where.id)))),
            create: vi.fn(async ({ data }: { data: Row }) => {
                if (data.kind === "full" && db.invoices.some((i) => i.kind === "full" && i.orderId === data.orderId)) throw new Error("unique");
                const row = { issuedAt: new Date("2026-11-28T21:05:00Z"), ...data };
                db.invoices.push(row);
                return { ...row };
            })
        },
        hospitalityCounter: {
            upsert: vi.fn(async ({ where }: { where: { key: string } }) => {
                const value = (db.counters.get(where.key) ?? 0) + 1;
                db.counters.set(where.key, value);
                return { key: where.key, value };
            })
        },
        hospitalityAuditEvent: { create: vi.fn(async ({ data }: { data: Row }) => (db.audits.push(data), data)) },
        hospitalityPrintRoute: {
            createMany: vi.fn(async () => ({ count: 1 })),
            findUnique: vi.fn(async () => null),
            deleteMany: vi.fn(async () => ({ count: 0 }))
        }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: { ...client, $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client)) }
    };
});
vi.mock("@polaris/app-host", () => ({
    host: {
        receiptPrinters: {
            printTicket: db.printTicket,
            listPrinters: vi.fn(async () => [{ id: "till", name: "Till", address: "192.168.1.50", port: 9100, paper: "80", role: "receipt", problem: null }])
        },
        domainService: { appBaseUrl: vi.fn(async () => "https://polaris.example.test") },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => undefined) }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));

const invoices = await import("@polaris-app/hospitality/src/lib/invoices");
const { customerInput } = await import("@polaris-app/hospitality/src/model/invoice-schemas");

const waiter = { id: "u1", name: "Ana" };
const customer = customerInput.parse({ name: "Acme SL", taxId: "B12345674", address: "Calle Mayor 1", postcode: "28013", city: "Madrid", country: "ES" });
const other = customerInput.parse({ name: "Someone Else SA", taxId: "A58818501", address: "Gran Via 2", postcode: "28013", city: "Madrid", country: "ES" });

function order(id: string, over: Row = {}): Record<string, unknown> {
    return {
        id, venueId: VENUE, status: "paid", ticketNo: `T2026-00000${id.slice(-1)}`, version: 1, receiptToken: null, closedAt: new Date("2026-11-28T21:00:00Z"),
        discount: null, taxIncluded: true, serviceBp: 0, refunds: 0,
        lines: [
            { id: "l1", name: "Paella", quantity: 2, unitPrice: 1500, taxRateBp: 1000, modifiers: null, discount: null, status: "served" },
            { id: "l2", name: "Rioja", quantity: 1, unitPrice: 2000, taxRateBp: 2100, modifiers: null, discount: null, status: "served" }
        ],
        ...over
    };
}

function venue(id: string, over: Row = {}) {
    return { id, name: "Bar Pepe", businessName: "Pepe Hostelería SL", taxId: "B87654321", address: "Plaza 2, Madrid", currency: "EUR", invoicePrefix: "F", invoiceRequestDays: null, timeZone: "Europe/Madrid", country: "ES", printers: { till: "till" }, ...over };
}

beforeEach(() => {
    db.orders = new Map([[O1, order(O1)], [O2, order(O2)], [O3, order(O3, { venueId: OTHER })]]);
    db.venues = new Map([[VENUE, venue(VENUE)], [OTHER, venue(OTHER, { invoicePrefix: "B" })]]);
    db.invoices = [];
    db.counters = new Map([[`${VENUE}:ticket:2026`, 41]]);
    db.audits = [];
    db.printTicket.mockClear();
});

describe("issuing a full invoice", () => {
    it("numbers it from the venue's own series, replacing the check's ticket, with its tax per rate", async () => {
        const year = new Date().getFullYear();
        const { invoice, created } = await invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter });
        expect(created).toBe(true);
        expect(invoice.number).toBe(`F${year}-000001`);
        expect(invoice.replacesTicketNo).toBe("T2026-000001");
        expect(invoice.total).toBe(5000);
        expect(invoice.taxes).toEqual([{ rateBp: 2100, base: 1653, amount: 347 }, { rateBp: 1000, base: 2727, amount: 273 }]);
        expect(invoice.seller).toEqual({ name: "Bar Pepe", businessName: "Pepe Hostelería SL", taxId: "B87654321", address: "Plaza 2, Madrid" });
        expect(invoice.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
        // The tickets' counter is untouched.
        expect(db.counters.get(`${VENUE}:ticket:2026`)).toBe(41);
        expect(db.audits).toEqual([expect.objectContaining({ kind: "invoice.issue", actorName: "Ana", subjectId: invoice.id })]);
    });

    it("answers the invoice already issued, whatever data comes with the second ask, and takes no number", async () => {
        const first = await invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter });
        const again = await invoices.issueInvoice(O1, other, { kind: "guest" });
        expect(again.created).toBe(false);
        expect(again.invoice.id).toBe(first.invoice.id);
        expect(again.invoice.customer.name).toBe("Acme SL");
        expect(db.invoices).toHaveLength(1);
        expect([...db.counters.entries()].filter(([k]) => k.includes(":invoice:"))).toEqual([[`${VENUE}:invoice:${new Date().getFullYear()}`, 1]]);
    });

    it("numbers the next check one after, and another venue from its own series", async () => {
        const year = new Date().getFullYear();
        await invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter });
        const second = await invoices.issueInvoice(O2, customer, { kind: "staff", actor: waiter });
        const elsewhere = await invoices.issueInvoice(O3, customer, { kind: "staff", actor: waiter });
        expect(second.invoice.number).toBe(`F${year}-000002`);
        expect(elsewhere.invoice.number).toBe(`B${year}-000001`);
    });

    it("refuses a check that is not paid, and one that had money given back", async () => {
        db.orders.set(O1, order(O1, { status: "open" }));
        await expect(invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter })).rejects.toThrow("invoice.notPaid");
        db.orders.set(O1, order(O1, { status: "walkout" }));
        await expect(invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter })).rejects.toThrow("invoice.notPaid");
        db.orders.set(O2, order(O2, { refunds: 1 }));
        await expect(invoices.issueInvoice(O2, customer, { kind: "staff", actor: waiter })).rejects.toThrow("invoice.refunded");
        expect(db.invoices).toHaveLength(0);
        // A refused issue takes no number: the series keeps no gap.
        expect([...db.counters.keys()].some((k) => k.includes(":invoice:"))).toBe(false);
    });

    it("answers another venue's device as if the check did not exist", async () => {
        const device = { id: "d1", name: "Bar till", device: true, venueId: OTHER };
        await expect(invoices.issueInvoice(O1, customer, { kind: "staff", actor: device })).rejects.toThrow("orders.gone");
        await invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter });
        await expect(invoices.invoicesOfOrder(O1, device)).rejects.toThrow("orders.gone");
    });

    it("tells staff to add the venue's legal data, and a guest that it is not offered", async () => {
        db.venues.set(VENUE, venue(VENUE, { taxId: "" }));
        await expect(invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter })).rejects.toThrow("invoice.venueIncomplete");
        await expect(invoices.issueInvoice(O1, customer, { kind: "guest" })).rejects.toThrow("invoice.notOffered");
    });

    it("prints on the till printer as a receipt document with a QR to its page, once per invoice", async () => {
        const { invoice } = await invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter });
        await expect(invoices.printInvoice(invoice.id, waiter, false)).resolves.toBe("printed");
        const [printer, doc, , key] = db.printTicket.mock.calls[0] as [string, { kind: string; qr?: string; meta: { value: string }[] }, unknown, string];
        expect(printer).toBe("till");
        expect(doc.kind).toBe("receipt");
        expect(doc.meta.map((m) => m.value)).toContain(invoice.number);
        expect(doc.qr).toBe(`https://polaris.example.test/hospitality-link/f/${invoice.token}`);
        expect(key).toBe(`invoice:${invoice.id}`);
    });
});

describe("the customer's request from the receipt", () => {
    beforeEach(() => {
        db.orders.set(O1, order(O1, { receiptToken: RECEIPT }));
    });

    it("issues at once while the window is open, and offers the page after", async () => {
        const at = new Date("2026-12-15T10:00:00Z");
        await expect(invoices.invoiceOffer(RECEIPT, at)).resolves.toEqual({ token: null, number: null, open: true, until: "2026-12-31" });
        const invoice = await invoices.requestInvoice(RECEIPT, customer, at);
        expect(invoice.via).toBe("guest");
        expect(db.audits.at(-1)).toMatchObject({ kind: "invoice.issue", actorKind: "guest" });
        await expect(invoices.invoiceOffer(RECEIPT, at)).resolves.toEqual({ token: invoice.token, number: invoice.number, open: false, until: null });
        // A second request answers the same invoice, even after the window.
        await expect(invoices.requestInvoice(RECEIPT, other, new Date("2027-06-01T00:00:00Z"))).resolves.toMatchObject({ id: invoice.id });
    });

    it("is refused once the window closed, or when the venue takes none online", async () => {
        await expect(invoices.requestInvoice(RECEIPT, customer, new Date("2027-01-01T00:00:00Z"))).rejects.toThrow("invoice.closed");
        db.venues.set(VENUE, venue(VENUE, { invoiceRequestDays: 0 }));
        await expect(invoices.requestInvoice(RECEIPT, customer, new Date("2026-11-29T00:00:00Z"))).rejects.toThrow("invoice.closed");
        expect(db.invoices).toHaveLength(0);
    });

    it("opens nothing for an unknown or malformed token", async () => {
        await expect(invoices.requestInvoice("x".repeat(32), customer)).rejects.toThrow("invoice.gone");
        await expect(invoices.requestInvoice("../../etc", customer)).rejects.toThrow("invoice.gone");
        await expect(invoices.invoiceOffer("short")).resolves.toBeNull();
    });
});

describe("rectifying after money given back", () => {
    const lines = order(O1).lines as { id: string; quantity: number; unitPrice: number; taxRateBp: number; status: string }[];

    it("issues a rectifying invoice from its own series for what went back, naming the invoice", async () => {
        const year = new Date().getFullYear();
        const { invoice } = await invoices.issueInvoice(O1, customer, { kind: "staff", actor: waiter });
        const client = (await import("@polaris/db")).prisma as never;
        const number = await invoices.rectifyRefund(client, { orderId: O1, refundId: "0196f1d2-0000-7000-8000-0000000000e1", given: 3000, lineIds: ["l1"], lines }, waiter);
        expect(number).toBe(`FR${year}-000001`);
        const made = db.invoices.find((i) => i.kind === "rectifying");
        expect(made).toMatchObject({ correctsId: invoice.id, total: -3000, customerTaxId: "B12345674", replacesTicketNo: "T2026-000001" });
        expect(made?.taxes).toEqual([{ rateBp: 1000, base: -2727, amount: -273 }]);
        const all = await invoices.invoicesOfOrder(O1, waiter);
        expect(all.map((i) => [i.kind, i.correctsNumber])).toEqual([["full", null], ["rectifying", invoice.number]]);
    });

    it("issues nothing for a check with no full invoice", async () => {
        const client = (await import("@polaris/db")).prisma as never;
        await expect(invoices.rectifyRefund(client, { orderId: O2, refundId: "0196f1d2-0000-7000-8000-0000000000e2", given: 500, lineIds: [], lines }, waiter)).resolves.toBeNull();
        expect(db.invoices).toHaveLength(0);
    });
});
