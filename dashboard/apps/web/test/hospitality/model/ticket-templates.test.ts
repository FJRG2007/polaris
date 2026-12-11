/**
 * Ticket templates, the VOID paper and split printing, down to the ESC/POS
 * bytes the printer gets: a template adds lines, sizes the name, prints
 * copies (one cut each) and turns sections off, but never changes an amount;
 * the VOID paper names the table and marks the items voided; the receipt's
 * drawer pulse is `ESC p` once, after every copy; and one firing becomes one
 * paper per station (drinks apart from food) unless stations are combined.
 */

import { describe, expect, it } from "vitest";
import { voidTicket } from "@polaris-app/hospitality/src/model/void-ticket";
import { kitchenPapers } from "@polaris-app/hospitality/src/model/kitchen-papers";
import type { TicketWords } from "@polaris-app/hospitality/src/model/order-tickets";
import { encodeEscPos, previewText, ticketDocumentSchema, ticketToPrint } from "@polaris/core/receipt-print";
import { samplePaper, samplePrint, type SampleWords } from "@polaris-app/hospitality/src/model/ticket-samples";
import { applyTemplate, DEFAULT_TEMPLATE, readTemplates, ticketTemplateSchema } from "@polaris-app/hospitality/src/model/ticket-templates";

const PROFILE = { paper: "80" as const, codepage: "cp858" as const };
const labels = { subtotal: "Subtotal", total: "Total", tip: "Tip", change: "Change", voided: "VOIDED", taxBase: (rate: string, base: string) => `${rate} base ${base}` };
const ticketWords: TicketWords = {
    receiptTitle: "RECEIPT",
    billTitle: "BILL",
    ticket: "Ticket",
    date: "Date",
    table: "Table",
    covers: "Covers",
    waiter: "Waiter",
    note: "Note",
    paidSoFar: "Paid",
    due: "Due",
    discount: "Discount",
    rounding: "Rounding",
    tax: (rate) => `VAT ${rate}`,
    method: (m) => m,
    course: (c) => `Course ${c}`
};
const words: SampleWords = {
    ticket: ticketWords,
    voids: { title: "VOID", reason: "Reason", by: "By" },
    say: (key, values) => [key, ...Object.values(values ?? {})].join(" "),
    items: { drink: "Beer", dish: "Squid", side: "Fries" },
    table: "Table 12",
    waiter: "Ana",
    station: "Kitchen",
    discounts: { line: "Happy hour", order: "Regular" }
};
const venue = { name: "Bar Sol", businessName: "", taxId: "B12345678", address: "Calle Feria 1", phone: "+34 955 000 000", currency: "EUR", footer: "Thanks" };
const at = new Date("2026-12-07T21:30:00Z");
const ascii = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const count = (haystack: Uint8Array, needle: readonly number[]) => {
    let n = 0;
    for (let i = 0; i <= haystack.length - needle.length; i++) if (needle.every((b, j) => haystack[i + j] === b)) n++;
    return n;
};
const CUT = [0x1d, 0x56];
const KICK = [0x1b, 0x70, 0, 50, 50];

describe("hospitality ticket templates", () => {
    it("reads each kind on its own: one damaged kind never resets another", () => {
        const read = readTemplates({ receipt: { header: ["Wifi: sol"], copies: 2 }, kitchen: { copies: 99 } });
        expect(read.receipt.header).toEqual(["Wifi: sol"]);
        expect(read.receipt.copies).toBe(2);
        expect(read.kitchen).toEqual(DEFAULT_TEMPLATE);
        expect(readTemplates("junk").report).toEqual(DEFAULT_TEMPLATE);
        expect(ticketTemplateSchema.safeParse({ header: ["x".repeat(65)] }).success).toBe(false);
    });

    it("the default template prints exactly the paper it was given", () => {
        const paper = samplePaper("receipt", venue, words, "es-ES", at);
        const applied = applyTemplate(paper, DEFAULT_TEMPLATE, "Waiter");
        expect(ticketDocumentSchema.parse(applied)).toEqual(ticketDocumentSchema.parse(paper));
    });

    it("adds lines, sizes the name, drops the waiter and the tax rows, prints copies - and keeps every amount", () => {
        const paper = samplePaper("receipt", venue, words, "es-ES", at);
        const template = ticketTemplateSchema.parse({ header: ["Happy hour 18-20"], footer: ["See you soon"], bigName: true, copies: 2, waiter: false, taxes: false });
        const doc = ticketDocumentSchema.parse(applyTemplate(paper, template, "Waiter"));
        const plain = ticketDocumentSchema.parse(paper);
        expect(doc.totals?.total).toBe(plain.totals?.total);
        expect(doc.totals?.subtotal).toBe(plain.totals?.subtotal);
        expect(doc.lines).toEqual(plain.lines);
        expect(doc.totals?.taxes).toEqual([]);
        expect(doc.meta.some((m) => m.label === "Waiter")).toBe(false);
        expect(doc.header[0]).toMatchObject({ large: true, bold: true });
        const bytes = encodeEscPos(ticketToPrint(doc, labels), PROFILE);
        const text = ascii(bytes);
        expect(text).toContain("Happy hour 18-20");
        expect(text).toContain("See you soon");
        expect(count(bytes, CUT)).toBe(2);
        // 2400 of lines, less 10% on the 14.50 dish and 1.00 off the check.
        expect(plain.totals?.total).toBe(2155);
    });

    it("kicks the drawer once, after every copy, only when the receipt says so", () => {
        const paper = { ...samplePaper("receipt", venue, words, "es-ES", at), openDrawer: true };
        const bytes = encodeEscPos(ticketToPrint(ticketDocumentSchema.parse(applyTemplate(paper, { ...DEFAULT_TEMPLATE, copies: 3 })), labels), PROFILE);
        expect(count(bytes, KICK)).toBe(1);
        expect(count(bytes, CUT)).toBe(3);
        const lastCut = ascii(bytes).lastIndexOf(String.fromCharCode(...CUT));
        expect(ascii(bytes).indexOf(String.fromCharCode(...KICK))).toBeGreaterThan(lastCut);
        const quiet = encodeEscPos(ticketToPrint(ticketDocumentSchema.parse(samplePaper("receipt", venue, words, "es-ES", at)), labels), PROFILE);
        expect(count(quiet, KICK)).toBe(0);
    });

    it("draws every kind's preview with the printer layer's own layout", () => {
        for (const kind of ["receipt", "kitchen", "void", "report"] as const) {
            const lines = previewText(samplePrint(kind, DEFAULT_TEMPLATE, venue, words, labels, "es-ES", at, "Waiter"), PROFILE);
            expect(lines.length).toBeGreaterThan(3);
            expect(lines.every((l) => l.length <= 48)).toBe(true);
        }
        expect(previewText(samplePrint("receipt", DEFAULT_TEMPLATE, venue, words, labels, "es-ES", at), PROFILE).some((l) => l.includes("[QR]"))).toBe(true);
        const noQr = previewText(samplePrint("receipt", { ...DEFAULT_TEMPLATE, qr: false }, venue, words, labels, "es-ES", at), PROFILE);
        expect(noQr.some((l) => l.includes("[QR]"))).toBe(false);
    });

    it("shows the venue's phone, both kinds of discount with their reasons, and the paid total on the sample receipt", () => {
        const lines = previewText(samplePrint("receipt", DEFAULT_TEMPLATE, venue, words, labels, "es-ES", at), PROFILE);
        const text = lines.join("\n");
        expect(text).toContain("+34 955 000 000");
        expect(text).toContain("Happy hour");
        expect(text).toContain("Regular");
        const paper = ticketDocumentSchema.parse(samplePaper("receipt", venue, words, "es-ES", at));
        expect(paper.totals?.total).toBeGreaterThan(0);
        expect(text).toContain(new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2 }).format(paper.totals!.total / 100));
    });

    it("heads the receipt with the venue's logo only when the template keeps it on", () => {
        const logo = { width: 8, height: 1, bits: "gA==" };
        const withLogo = previewText(samplePrint("receipt", DEFAULT_TEMPLATE, venue, words, labels, "es-ES", at, undefined, logo), PROFILE);
        expect(withLogo.some((l) => l.includes("[LOGO]"))).toBe(true);
        const off = previewText(samplePrint("receipt", { ...DEFAULT_TEMPLATE, logo: false }, venue, words, labels, "es-ES", at, undefined, logo), PROFILE);
        expect(off.some((l) => l.includes("[LOGO]"))).toBe(false);
        const none = previewText(samplePrint("receipt", DEFAULT_TEMPLATE, venue, words, labels, "es-ES", at), PROFILE);
        expect(none.some((l) => l.includes("[LOGO]"))).toBe(false);
    });
});

describe("hospitality VOID paper", () => {
    it("names the table large under VOID, marks the items voided, says why and who, and beeps", () => {
        const doc = ticketDocumentSchema.parse(
            voidTicket({
                stationName: "Kitchen",
                order: { place: "Table 4", pickupNo: null, waiterName: "Ana" },
                lines: [{ id: "l", name: "Squid", quantity: 1, unitPrice: 1450, taxRateBp: 1000, modifiers: [{ name: "onion", price: 0, remove: true }], discount: null, note: "", course: 1, station: "kitchen", status: "sent" }],
                reason: "Wrong table",
                by: "Ana",
                locale: "es-ES",
                at,
                words: { ...words.voids, date: "Date", course: (c) => `Course ${c}`, without: (n) => `No ${n}` }
            })
        );
        expect(doc.header.map((h) => h.text)).toEqual(["Kitchen", "VOID", "Table 4"]);
        expect(doc.header[1]).toMatchObject({ large: true, bold: true });
        expect(doc.lines[0]).toMatchObject({ voided: true, total: 0, modifiers: [{ label: "No onion", amount: 0 }] });
        expect(doc.meta).toEqual(expect.arrayContaining([{ label: "Reason", value: "Wrong table" }, { label: "By", value: "Ana" }]));
        const bytes = encodeEscPos(ticketToPrint(doc, labels), PROFILE);
        const text = ascii(bytes);
        expect(text).toContain("VOID");
        expect(text).toContain("VOIDED");
        expect(text).toContain("Wrong table");
        expect(count(bytes, [0x1b, 0x42])).toBe(1);
        expect(count(bytes, KICK)).toBe(0);
    });
});

describe("hospitality split printing", () => {
    const stations = { bar: "p-bar", kitchen: "p-kitchen", grill: "p-kitchen" };

    it("prints one paper per station, two stations on one printer as two papers", () => {
        expect(kitchenPapers(["bar", "kitchen", "grill"], stations, {}, false)).toEqual([
            { printerId: "p-bar", stations: ["bar"] },
            { printerId: "p-kitchen", stations: ["kitchen"] },
            { printerId: "p-kitchen", stations: ["grill"] }
        ]);
    });

    it("combines the stations sharing a printer into one paper when asked", () => {
        expect(kitchenPapers(["bar", "kitchen", "grill"], stations, {}, true)).toEqual([
            { printerId: "p-bar", stations: ["bar"] },
            { printerId: "p-kitchen", stations: ["kitchen", "grill"] }
        ]);
    });

    it("prints a station's copies on their printers, never twice on one, and none for a station with no printer", () => {
        expect(kitchenPapers(["kitchen", "terrace"], stations, { kitchen: ["p-pass", "p-kitchen", "p-pass"], terrace: ["p-pass"] }, false)).toEqual([
            { printerId: "p-kitchen", stations: ["kitchen"] },
            { printerId: "p-pass", stations: ["kitchen"] }
        ]);
    });
});
