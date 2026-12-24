/**
 * The edge between Finance and the core document reader: its answer in
 * Finance's terms, with the held-back fields kept apart.
 */

import { describe, expect, it } from "vitest";
import { fromReaderReceipt, pricesFromDocument, toCents } from "@polaris-app/finance/src/model/documents";

describe("document reader adapter", () => {
    it("turns a read receipt into cents and Finance's units", () => {
        const document = fromReaderReceipt({
            fields: {
                merchant: " Distribuciones Norte SL ",
                merchantTaxId: "B12345678",
                date: "2026-11-30",
                total: 121.0,
                subtotal: 100,
                taxAmount: 21,
                currency: "EUR",
                taxes: [{ rate: 21, base: 100, amount: 21 }],
                items: [
                    { name: "Tomate pera", quantity: 5, unit: "kg", unitPrice: 2.1, total: 10.5 },
                    { name: "Envase", quantity: 1, unit: "box" }
                ]
            },
            review: [{ field: "documentNumber", reason: "disagreement", values: ["A-1", "A-7"] }],
            confidence: "low"
        });
        expect(document).toMatchObject({
            supplierName: "Distribuciones Norte SL",
            supplierTaxId: "B12345678",
            totalCents: 12100,
            subtotalCents: 10000,
            taxCents: 2100,
            number: null,
            toConfirm: ["documentNumber"],
            confident: false
        });
        expect(document.lines).toEqual([
            { name: "Tomate pera", quantity: 5, unit: "kg", unitPriceCents: 210, totalCents: 1050 },
            { name: "Envase", quantity: 1, unit: null, unitPriceCents: null, totalCents: null }
        ]);
        expect(toCents(0.105)).toBe(11);
        expect(toCents(Number.NaN)).toBeNull();
    });
});

describe("prices from a read document", () => {
    it("turns its lines into prices and skips what a price cannot be made of", () => {
        const document = fromReaderReceipt({
            fields: {
                merchant: "Distribuciones Pérez",
                merchantTaxId: "B12345678",
                date: "2026-11-30",
                currency: "EUR",
                taxes: [{ rate: 10 }],
                items: [
                    { name: "Tomate pera", quantity: 5, unit: "kg", unitPrice: 1.2 },
                    { name: "Aceite 5 l", total: 32.5 },
                    { name: "Nothing" }
                ]
            },
            review: [],
            confidence: "high"
        });
        expect(pricesFromDocument(document)).toEqual([
            { supplierName: "Distribuciones Pérez", supplierTaxId: "B12345678", description: "Tomate pera", date: "2026-11-30", currency: "EUR", quantity: 5, unit: "kg", lineCents: 600, vatBps: 1000, includesVat: false },
            { supplierName: "Distribuciones Pérez", supplierTaxId: "B12345678", description: "Aceite 5 l", date: "2026-11-30", currency: "EUR", quantity: 1, unit: "", lineCents: 3250, vatBps: 1000, includesVat: false }
        ]);
        expect(pricesFromDocument({ ...document, date: null })).toEqual([]);
    });
});
