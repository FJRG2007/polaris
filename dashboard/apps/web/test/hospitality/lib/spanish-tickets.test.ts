/**
 * A Spanish bar's paper, byte for byte: the station order (comanda) and the
 * simplified invoice built with the es-ES words the till really uses, laid out
 * by the printer layer and encoded for a 58 mm and an 80 mm ESC/POS printer.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/app-host", () => ({ host: { i18nRequest: { getLocale: vi.fn(async () => "es-ES"), getClient: vi.fn(async () => undefined) } } }));

const print = await import("@polaris/core/receipt-print");
const { hospitalityCatalogs } = await import("@polaris-app/hospitality/messages");
const printing = await import("@polaris-app/hospitality/src/lib/printing");
const tickets = await import("@polaris-app/hospitality/src/model/order-tickets");

const t = hospitalityCatalogs.translator("es-ES", "hospitality");
const words = printing.ticketWords(t);
const labels = printing.ticketLabels(t);
const AT = new Date("2026-12-02T21:00:00Z");
const VENUE = { name: "Bar Ejemplo", businessName: "Ejemplo SL", taxId: "B00000000", address: "Calle Mayor 1, Sevilla", currency: "EUR", footer: "Gracias" };

function line(id: string, name: string, over: Partial<import("@polaris-app/hospitality/src/model/order-tickets").PrintLine> = {}) {
    return { id, name, quantity: 1, unitPrice: 1000, taxRateBp: 1000, modifiers: [], discount: null, note: "", course: 1, station: "kitchen", status: "sent", ...over };
}

const ORDER = {
    ticketNo: "T2026-000042",
    place: "Mesa 4",
    covers: 3,
    waiterName: "Ana",
    note: "",
    discount: null,
    taxIncluded: true,
    lines: [
        line("l1", "Jamón ibérico", { course: 1, modifiers: [{ name: "Ración", price: 0 }], note: "Sin pan" }),
        line("l2", "Pulpo a la gallega", { course: 2, unitPrice: 1450 }),
        line("l3", "Caña", { course: 0, unitPrice: 250, station: "bar" })
    ],
    payments: []
};

function bytesOf(document: import("@polaris/core/receipt-print").TicketDocumentInput, paper: "58" | "80"): { bytes: Uint8Array; text: string[] } {
    const laid = print.ticketToPrint(print.ticketDocumentSchema.parse(document), labels);
    const profile = { paper, codepage: "cp858" as const };
    return { bytes: print.encodeEscPos(laid, profile), text: print.previewText(laid, profile) };
}

function contains(haystack: Uint8Array, needle: readonly number[]): boolean {
    outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
        for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
        return true;
    }
    return false;
}

describe.each(["58", "80"] as const)("Spanish tickets on %s mm paper", (paper) => {
    const columns = paper === "58" ? 32 : 48;

    it("prints the comanda with accents, courses in Spanish, guests, a beep and a cut", () => {
        const kitchen = tickets.kitchenTicket({ stationName: "Cocina", order: ORDER, lines: ORDER.lines.filter((l) => l.station === "kitchen"), locale: "es-ES", at: AT, words });
        const { bytes, text } = bytesOf(kitchen, paper);
        expect(Array.from(bytes.slice(0, 5))).toEqual([0x1b, 0x40, 0x1b, 0x74, 19]);
        // "Jamón ibérico": ó = 0xA2, é = 0x82 in PC858.
        expect(contains(bytes, [0x4a, 0x61, 0x6d, 0xa2, 0x6e])).toBe(true);
        expect(contains(bytes, [0x69, 0x62, 0x82, 0x72])).toBe(true);
        expect(contains(bytes, [0x1d, 0x56, 0x42, 3])).toBe(true);
        expect(contains(bytes, [0x1b, 0x42])).toBe(true);
        const joined = text.join("\n");
        expect(joined).toContain("-- 1º --");
        expect(joined).toContain("-- 2º --");
        expect(joined).toContain("Comensales");
        expect(joined).not.toContain("€");
        for (const row of text) expect(row.length).toBeLessThanOrEqual(columns);
    });

    it("prints the simplified invoice with the euro sign and one VAT line per rate", () => {
        const paid = { ...ORDER, lines: ORDER.lines.map((l) => ({ ...l, status: "served" })), payments: [{ method: "cash", amount: 3000, tip: 0, rounding: 0, tendered: 5000 }] };
        const receipt = tickets.receiptTicket({ venue: VENUE, order: paid as never, locale: "es-ES", at: AT, words, kickDrawer: true });
        const { bytes, text } = bytesOf(receipt, paper);
        const joined = text.join("\n");
        expect(joined.replace(/\s+/g, " ")).toContain("FACTURA SIMPLIFICADA");
        expect(joined).toContain("B00000000");
        expect(joined).toContain("T2026-000042");
        // 10 % VAT, said once: "IVA 10 %", the base and the amount.
        const vat = text.filter((row) => row.includes("IVA"));
        expect(vat).toHaveLength(1);
        expect(vat[0]!.match(/10/g)).toHaveLength(1);
        expect(vat[0]).toMatch(/base/);
        // The euro sign is 0xD5 in PC858.
        expect(contains(bytes, [0xd5])).toBe(true);
        // Drawer pulse once, after the cut.
        expect(contains(bytes, [0x1b, 0x70, 0, 50, 50])).toBe(true);
        for (const row of text) expect(row.length).toBeLessThanOrEqual(columns);
    });
});
