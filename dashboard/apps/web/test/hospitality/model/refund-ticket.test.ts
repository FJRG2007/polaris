/**
 * The refund slip: which check it corrects, what went back and how, who gave
 * it and who approved it - laid out by the real printer layout, as on paper.
 */

import { describe, expect, it } from "vitest";
import * as print from "@polaris/core/receipt-print";
import { ticketDocumentSchema } from "@polaris-app/hospitality/src/model/print-contract";
import { refundTicket, type RefundTicketInput } from "@polaris-app/hospitality/src/model/refund-ticket";

const WORDS = {
    title: "REFUND TICKET",
    ofTicket: "Refund of ticket",
    date: "Date",
    by: "Given by",
    approvedBy: "Approved by",
    unconfirmed: "Pending manager",
    reason: "Reason",
    amountLine: "Amount given back",
    method: "In cash"
};

const LABELS: print.TicketLabels = { subtotal: "Subtotal", total: "REFUNDED", tip: "Tip", change: "Change", voided: "VOID", taxBase: (r, b) => `${r} base ${b}` };

function input(overrides: Partial<RefundTicketInput> = {}): RefundTicketInput {
    return {
        venue: { name: "Bar Test", businessName: "", taxId: "B12345678", address: "Main St 1", currency: "USD", footer: "Thanks" },
        order: { ticketNo: "T2026-000042" },
        refund: { method: "cash", amount: 650, reason: "Cold soup", byName: "Ana", approvedByName: "Marta", confirmation: "confirmed", createdAt: new Date("2026-11-28T20:15:00Z") },
        lines: [{ name: "Soup", quantity: 1, unitPrice: 650, total: 650 }],
        locale: "en-US",
        words: WORDS,
        ...overrides
    };
}

function paper(value: RefundTicketInput): string {
    const ticket = print.ticketDocumentSchema.parse(refundTicket(value));
    return print.previewText(print.ticketToPrint(ticket, LABELS), { paper: "80", codepage: "cp858" }).join("\n");
}

describe("refundTicket", () => {
    it("keeps to the print contract on both sides", () => {
        expect(ticketDocumentSchema.parse(refundTicket(input())).kind).toBe("refund");
        expect(print.ticketDocumentSchema.parse(refundTicket(input())).kind).toBe("refund");
    });

    it("prints the corrected check, who gave and approved it, and negative amounts", () => {
        const text = paper(input());
        expect(text).toContain("REFUND TICKET");
        expect(text).toContain("T2026-000042");
        expect(text).toContain("Marta");
        expect(text).toContain("Cold soup");
        expect(text).toMatch(/Soup\s+-\$6\.50/);
        expect(text).toMatch(/REFUNDED\s+-\$6\.50/);
    });

    it("opens the drawer for cash only", () => {
        expect(refundTicket(input()).openDrawer).toBe(true);
        const card = input({ refund: { ...input().refund, method: "card" } });
        expect(refundTicket(card).openDrawer).toBe(false);
        expect(refundTicket(card).payments?.[0]?.method).toBe("card");
        expect(refundTicket(input({ refund: { ...input().refund, method: "account" } })).payments?.[0]?.method).toBe("other");
    });

    it("says on paper when no manager confirmed it", () => {
        const text = paper(input({ refund: { ...input().refund, confirmation: "unconfirmed", approvedByName: "" } }));
        expect(text).toContain("Pending manager");
    });

    it("prints one amount line when it was not by item", () => {
        const doc = refundTicket(input({ lines: [] }));
        expect(doc.lines).toEqual([{ quantity: 1, name: "Amount given back", unitPrice: -650, total: -650 }]);
    });
});
