/**
 * Finance invoices, the pure part: totals from lines, states, which invoices
 * may be paid together, numbering and references, which movement settles
 * which invoice, the stored file's type, and the input schemas.
 */

import { describe, expect, it } from "vitest";
import { invoiceBatchInput, invoiceInput, invoiceSettleInput } from "@polaris-app/finance/src/model/schemas";
import {
    batchRefusal,
    invoiceState,
    invoiceTotal,
    nextInvoiceNumber,
    paymentReference,
    referenceHit,
    sniffInvoiceFile,
    suggestSettlements,
    type SettlementMovement,
    type SettlementTarget
} from "@polaris-app/finance/src/model/invoices";

const target = (patch: Partial<SettlementTarget> = {}): SettlementTarget => ({
    kind: "invoice",
    id: "i1",
    title: "INV-2026-0001",
    direction: "receivable",
    currency: "EUR",
    outstandingCents: 12_100,
    reference: "",
    contactId: null,
    names: ["Dymo Labs SL"],
    dueOn: "2026-11-30",
    ...patch
});

const movement = (patch: Partial<SettlementMovement> = {}): SettlementMovement => ({
    id: "m1",
    type: "income",
    amountCents: 12_100,
    currency: "EUR",
    date: "2026-11-28",
    text: "TRANSFERENCIA DE DYMO LABS SL",
    contactId: null,
    ...patch
});

describe("invoice totals and states", () => {
    it("adds VAT to the lines once, rounded to the cent", () => {
        expect(invoiceTotal([{ description: "Hours", quantity: 2.5, unitCents: 4000 }], 2100)).toEqual({ subtotalCents: 10_000, taxCents: 2100, totalCents: 12_100 });
        expect(invoiceTotal([{ description: "A", quantity: 3, unitCents: 333 }], null)).toEqual({ subtotalCents: 999, taxCents: 0, totalCents: 999 });
    });

    it("is paid, overdue, pending or only a document", () => {
        const base = { direction: "receivable" as const, amountCents: 1000, paidCents: 0, paidOn: null, dueOn: "2026-12-01" };
        expect(invoiceState(base, "2026-11-30")).toBe("pending");
        expect(invoiceState(base, "2026-12-02")).toBe("overdue");
        expect(invoiceState({ ...base, paidOn: "2026-11-01" }, "2026-12-02")).toBe("paid");
        expect(invoiceState({ ...base, paidCents: 1000 }, "2026-12-02")).toBe("paid");
        expect(invoiceState({ ...base, direction: null }, "2026-12-02")).toBe("document");
    });
});

describe("paying invoices together", () => {
    const open = { currency: "EUR", direction: "payable" as const, paid: false, batchId: null };
    it("takes unpaid invoices owed the same way in one currency", () => {
        expect(batchRefusal([open, { ...open, direction: null }], "payable")).toBeNull();
        expect(batchRefusal([open, { ...open, paid: true }], "payable")).toBe("paid");
        expect(batchRefusal([open, { ...open, batchId: "b2" }], "payable")).toBe("otherBatch");
        expect(batchRefusal([{ ...open, batchId: "b1" }], "payable", "b1")).toBeNull();
        expect(batchRefusal([open], "receivable")).toBe("direction");
        expect(batchRefusal([open, { ...open, currency: "USD" }], "payable")).toBe("currency");
    });
});

describe("numbers and references", () => {
    it("numbers the year's series after the highest one", () => {
        expect(nextInvoiceNumber(2026, [])).toBe("INV-2026-0001");
        expect(nextInvoiceNumber(2026, ["INV-2026-0012", "INV-2026-0003", "INV-2025-0099", "INV-2026-X"])).toBe("INV-2026-0013");
    });

    it("makes a reference that says which way the money goes", () => {
        expect(paymentReference("receivable", () => 0)).toBe("RCV-100000");
        expect(paymentReference("payable", () => 0.5)).toBe("PAY-550000");
    });

    it("finds a reference in a line past case, spaces and punctuation, never a short one", () => {
        expect(referenceHit("RCV-583951", "Transferencia rcv 583951 Dymo")).toBe(true);
        expect(referenceHit("RCV-583951", "Transferencia RCV-583952")).toBe(false);
        expect(referenceHit("AB1", "AB1 anything")).toBe(false);
    });
});

describe("settlement suggestions", () => {
    it("applies a reference match whatever the amount", () => {
        const [match] = suggestSettlements([target({ reference: "RCV-583951" })], [movement({ amountCents: 1, text: "PAGO RCV-583951" })]);
        expect(match).toMatchObject({ targetId: "i1", movementId: "m1", exact: true, confidence: 100, reasons: ["reference"] });
    });

    it("offers a close amount from the right party, never applies it", () => {
        const [match] = suggestSettlements([target()], [movement()]);
        expect(match).toMatchObject({ exact: false });
        expect(match!.confidence).toBeGreaterThanOrEqual(60);
        expect(match!.reasons).toContain("counterparty");
    });

    it("refuses another currency, the wrong way, or an amount far off", () => {
        expect(suggestSettlements([target()], [movement({ currency: "USD" })])).toEqual([]);
        expect(suggestSettlements([target()], [movement({ type: "expense" })])).toEqual([]);
        expect(suggestSettlements([target()], [movement({ amountCents: 9000 })])).toEqual([]);
    });

    it("gives each movement to one target and each target one movement, strongest first", () => {
        const matches = suggestSettlements([target({ id: "a" }), target({ id: "b", reference: "PAY-123456", direction: "receivable" })], [movement({ id: "m1", text: "ingreso PAY-123456" }), movement({ id: "m2" })]);
        expect(matches.map((match) => [match.targetId, match.movementId])).toEqual([
            ["b", "m1"],
            ["a", "m2"]
        ]);
    });
});

describe("stored documents", () => {
    it("reads the type from the bytes", () => {
        expect(sniffInvoiceFile(new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
        expect(sniffInvoiceFile(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
        expect(sniffInvoiceFile(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
        expect(sniffInvoiceFile(new TextEncoder().encode("RIFF0000WEBPVP8 "))).toBe("image/webp");
        expect(sniffInvoiceFile(new TextEncoder().encode("<html>"))).toBeNull();
    });
});

describe("invoice input", () => {
    const base = { source: "issued", senderName: "Me", currency: "EUR", issuedOn: "2026-12-01", items: [{ description: "Work", quantity: 1, unitCents: 1000 }] };
    it("keeps the reference upper case and checks it", () => {
        expect(invoiceInput.parse({ ...base, paymentRef: " rcv-583951 " }).paymentRef).toBe("RCV-583951");
        expect(invoiceInput.safeParse({ ...base, paymentRef: "a b" }).success).toBe(false);
    });

    it("needs somebody, an amount, and a due day after the issue", () => {
        expect(invoiceInput.safeParse({ ...base, senderName: "" }).success).toBe(false);
        expect(invoiceInput.safeParse({ ...base, items: [] }).success).toBe(false);
        expect(invoiceInput.safeParse({ ...base, source: "received", items: [], amountCents: 500 }).success).toBe(true);
        expect(invoiceInput.safeParse({ ...base, dueOn: "2026-11-01" }).success).toBe(false);
    });

    it("validates a batch and each kind of settlement", () => {
        const id = "00000000-0000-4000-8000-000000000001";
        expect(invoiceBatchInput.safeParse({ direction: "payable", invoiceIds: [] }).success).toBe(false);
        expect(invoiceBatchInput.parse({ direction: "payable", invoiceIds: [id], reference: "pay-1234" }).reference).toBe("PAY-1234");
        expect(invoiceSettleInput.safeParse({ action: "movement", kind: "invoice", id, movementId: id }).success).toBe(true);
        expect(invoiceSettleInput.safeParse({ action: "manual", id, paidOn: "2026-12-01" }).success).toBe(true);
        expect(invoiceSettleInput.safeParse({ action: "manual", id }).success).toBe(false);
    });
});
