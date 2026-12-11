/**
 * The bill, the receipt, the kitchen order and the test page, laid out by the
 * real printer layout: what is owed and what was paid, no prices for the
 * kitchen, and the drawer opened only by the first copy of a cash receipt.
 */

import { describe, expect, it } from "vitest";
import * as print from "@polaris/core/receipt-print";
import { orderTotals } from "@polaris-app/hospitality/src/model/pricing";
import { billTicket, kitchenTicket, receiptTicket, testPage, type PrintLine, type PrintOrder, type TicketWords } from "@polaris-app/hospitality/src/model/order-tickets";

const LABELS: print.TicketLabels = { subtotal: "Subtotal", total: "TOTAL", tip: "Tip", change: "Change", voided: "VOID", taxBase: (r, b) => `${r} base ${b}` };

const WORDS: TicketWords = {
    receiptTitle: "SIMPLIFIED INVOICE",
    billTitle: "BILL",
    ticket: "Ticket",
    date: "Date",
    table: "Table",
    covers: "Guests",
    waiter: "Served by",
    note: "Note",
    paidSoFar: "Paid so far",
    due: "Still to pay",
    discount: "Discount",
    rounding: "Rounding",
    tax: (rate) => `VAT ${rate}`,
    method: (m) => m,
    course: (c) => ["Now", "1st", "2nd", "Dessert"][c] ?? String(c)
};

const VENUE = { name: "Bar Sol", businessName: "Sol SL", taxId: "B00000000", address: "Calle Falsa 1", currency: "EUR", footer: "Thanks" };

function line(id: string, name: string, over: Partial<PrintLine> = {}): PrintLine {
    return { id, name, quantity: 1, unitPrice: 1000, taxRateBp: 1000, modifiers: [], discount: null, note: "", course: 0, station: "kitchen", status: "sent", ...over };
}

function order(over: Partial<PrintOrder> = {}): PrintOrder {
    return {
        ticketNo: "T2026-000001",
        place: "Table 4",
        covers: 2,
        waiterName: "Ana",
        note: "",
        discount: null,
        taxIncluded: true,
        lines: [line("l1", "Paella", { quantity: 2 }), line("l2", "Beer", { unitPrice: 300, station: "bar" }), line("l3", "Wine", { status: "void" })],
        payments: [],
        ...over
    };
}

const AT = new Date("2026-11-28T21:00:00Z");

function paper(document: ReturnType<typeof billTicket>): string {
    return print.previewText(print.ticketToPrint(print.ticketDocumentSchema.parse(document), LABELS), { paper: "80", codepage: "cp858" }).join("\n");
}

describe("billTicket", () => {
    it("prints what is owed, without the voided line, with the same total as the till", () => {
        const doc = billTicket({ venue: VENUE, order: order(), locale: "en-US", at: AT, words: WORDS });
        const parsed = print.ticketDocumentSchema.parse(doc);
        expect(parsed.kind).toBe("bill");
        expect(parsed.lines.map((l) => l.name)).toEqual(["Paella", "Beer"]);
        expect(parsed.totals?.total).toBe(orderTotals(order().lines.filter((l) => l.status !== "void")).total);
        expect(parsed.totals?.taxes[0]).toMatchObject({ rateBp: 1000, label: "VAT 10%" });
        expect(paper(doc)).toContain("Table 4");
    });

    it("shows what part is already paid and what is left", () => {
        const doc = billTicket({ venue: VENUE, order: order({ payments: [{ method: "card", amount: 1000, rounding: 0, tip: 0, tendered: null }] }), locale: "en-US", at: AT, words: WORDS });
        expect(doc.rows).toEqual([{ label: "Paid so far", amount: -1000 }, { label: "Still to pay", amount: 1300, bold: true }]);
    });
});

describe("receiptTicket", () => {
    const cash = { method: "cash", amount: 2300, rounding: 0, tip: 200, tendered: 3000 };

    it("prints the ticket number, the payment, the tip and the change", () => {
        const doc = receiptTicket({ venue: VENUE, order: order({ payments: [cash] }), locale: "en-US", at: AT, words: WORDS, kickDrawer: true });
        const parsed = print.ticketDocumentSchema.parse(doc);
        expect(parsed.kind).toBe("receipt");
        expect(parsed.meta[0]).toEqual({ label: "Ticket", value: "T2026-000001" });
        expect(parsed.totals).toMatchObject({ total: 2300, tip: 200, change: 500 });
        expect(parsed.payments).toEqual([{ method: "cash", label: "cash", amount: 2500 }]);
        expect(parsed.openDrawer).toBe(true);
        expect(paper(doc)).toContain("SIMPLIFIED INVOICE");
    });

    it("never opens the drawer for a copy or a card payment", () => {
        expect(receiptTicket({ venue: VENUE, order: order({ payments: [cash] }), locale: "en-US", at: AT, words: WORDS, kickDrawer: false }).openDrawer).toBe(false);
        const card = { method: "card", amount: 2300, rounding: 0, tip: 0, tendered: null };
        expect(receiptTicket({ venue: VENUE, order: order({ payments: [card] }), locale: "en-US", at: AT, words: WORDS, kickDrawer: true }).openDrawer).toBe(false);
    });
});

describe("kitchenTicket", () => {
    it("prints the table large, the lines by course, no prices, and beeps", () => {
        const lines = [line("l1", "Flan", { course: 3, note: "two spoons" }), line("l2", "Soup", { course: 1, modifiers: [{ name: "No salt", price: 50 }] })];
        const doc = kitchenTicket({ stationName: "Kitchen", order: order(), lines, locale: "en-US", at: AT, words: WORDS });
        const parsed = print.ticketDocumentSchema.parse(doc);
        expect(parsed.kind).toBe("kitchen");
        expect(parsed.totals).toBeUndefined();
        expect(parsed.header[1]).toMatchObject({ text: "Table 4", large: true });
        expect(parsed.lines.map((l) => [l.name, l.course, l.total])).toEqual([["Soup", "1st", 0], ["Flan", "Dessert", 0]]);
        expect(parsed.lines[0]?.modifiers).toEqual([{ label: "No salt", amount: 0 }]);
        expect(parsed.buzz).toBe(true);
        expect(paper(doc)).toContain("two spoons");
    });
});

describe("takeaway number", () => {
    const takeaway = { place: "#12", pickupNo: 12, covers: 0, waiterName: "" };
    const words = { ...WORDS, pickup: "Order", takeaway: "TAKEAWAY" };

    it("prints the number large on the receipt, labeled as the order and not a table", () => {
        const doc = receiptTicket({ venue: VENUE, order: order(takeaway), locale: "en-US", at: AT, words, kickDrawer: false });
        expect(doc.header).toContainEqual({ text: "#12", bold: true, large: true, align: "center" });
        expect(doc.meta).toContainEqual({ label: "Order", value: "#12" });
        expect(doc.meta).not.toContainEqual(expect.objectContaining({ label: "Table" }));
        expect(paper(doc)).toContain("#12");
    });

    it("marks the station order as takeaway over the number", () => {
        const doc = kitchenTicket({ stationName: "Kitchen", order: order(takeaway), lines: order().lines.slice(0, 1), locale: "en-US", at: AT, words });
        expect(doc.header?.map((h) => h.text)).toEqual(["Kitchen", "TAKEAWAY", "#12"]);
    });

    it("prints a table's papers as before", () => {
        const doc = kitchenTicket({ stationName: "Kitchen", order: order(), lines: order().lines.slice(0, 1), locale: "en-US", at: AT, words });
        expect(doc.header?.map((h) => h.text)).toEqual(["Kitchen", "Table 4"]);
        const receipt = receiptTicket({ venue: VENUE, order: order(), locale: "en-US", at: AT, words, kickDrawer: false });
        expect(receipt.header?.some((h) => h.text === "#12")).toBe(false);
    });
});

describe("allergies", () => {
    it("prints the guests' allergies large under the table on the station's paper", () => {
        const words = { ...WORDS, allergy: (list: string) => `ALLERGY: ${list}` };
        const doc = kitchenTicket({ stationName: "Kitchen", order: { ...order(), allergies: ["Nuts", "Milk"] }, lines: order().lines.slice(0, 1), locale: "en-US", at: AT, words });
        expect(print.ticketDocumentSchema.parse(doc).header.at(-1)).toMatchObject({ text: "ALLERGY: Nuts, Milk", bold: true, large: true });
    });

    it("prints nothing more when there are none", () => {
        const words = { ...WORDS, allergy: (list: string) => `ALLERGY: ${list}` };
        const doc = kitchenTicket({ stationName: "Kitchen", order: { ...order(), allergies: [] }, lines: order().lines.slice(0, 1), locale: "en-US", at: AT, words });
        expect(doc.header?.map((h) => h.text)).toEqual(["Kitchen", "Table 4"]);
    });
});

describe("testPage", () => {
    it("names the printer it came out of", () => {
        const words = { title: "PRINTER TEST PAGE", printer: "Printer", address: "Address", paper: "Paper", date: "Date", works: "It works", sample: "Ñ á €" };
        const doc = testPage({ printer: { name: "Kitchen", address: "192.168.1.60", paper: "80" }, locale: "en-US", at: AT, words });
        const text = paper(doc);
        expect(text).toContain("Kitchen");
        expect(text).toContain("192.168.1.60");
    });
});

describe("a delivery-only brand on the papers", () => {
    it("prints the brand under the venue on the receipt and first on the kitchen ticket", () => {
        const branded = { ...order(), brand: "Burger Lab", pickupNo: 12 };
        const receipt = receiptTicket({ venue: VENUE, order: branded, locale: "en-US", at: AT, words: WORDS, kickDrawer: false });
        const texts = (receipt.header ?? []).map((h) => h.text);
        expect(texts.indexOf("Burger Lab")).toBeGreaterThan(texts.indexOf("Sol SL"));
        const kitchen = kitchenTicket({ stationName: "Kitchen", order: branded, lines: order().lines.slice(0, 1), locale: "en-US", at: AT, words: WORDS });
        expect(kitchen.header?.[1]).toMatchObject({ text: "Burger Lab", bold: true, large: true });
    });

    it("prints nothing more without one", () => {
        const kitchen = kitchenTicket({ stationName: "Kitchen", order: { ...order(), brand: null }, lines: order().lines.slice(0, 1), locale: "en-US", at: AT, words: WORDS });
        expect(kitchen.header?.map((h) => h.text)).toEqual(["Kitchen", "Table 4"]);
    });
});
