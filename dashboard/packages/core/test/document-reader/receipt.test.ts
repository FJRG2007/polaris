import { describe, expect, it } from "vitest";
import * as reader from "../../src/document-reader/index.js";
import { INJECTION_INVOICE, SUPPLIER_TICKET, SUPPLIER_TICKET_REPLY } from "./fixtures/documents.js";

const ticketLines = SUPPLIER_TICKET.split("\n");

function read(reply: string, context: Partial<reader.ReceiptContext> = {}) {
    return reader.checkReceipt(reader.parseReceiptReply(reply), { source: "text-layer", ...context });
}

describe("parsing a receipt reply", () => {
    it("finds the object past a think block and an unclosed fence", () => {
        expect(reader.extractJsonObject('<think>{"no"}</think>```json\n{"merchant": "A {b}"')).toBeNull();
        expect(reader.extractJsonObject('Sure! ```json\n{"merchant": "A {b}"}\n')).toEqual({ merchant: "A {b}" });
    });

    it("reads Spanish separators, a day-first date and a symbol for the currency", () => {
        const { fields, review } = reader.parseReceiptReply(SUPPLIER_TICKET_REPLY);
        expect(review).toEqual([]);
        expect(fields).toMatchObject({
            total: 4.15,
            date: "2026-04-03",
            currency: "EUR",
            taxes: [{ rate: 10, base: 3.77, amount: 0.38 }]
        });
        expect(fields.items?.map((item) => item.unit)).toEqual(["unit", "kg"]);
    });

    it("holds back a field that fails its own validation and keeps the rest", () => {
        const { fields, review } = reader.parseReceiptReply(
            '{"merchant": "Tienda Ejemplo", "date": "31/02/2026", "total": "12,50", "currency": "NPR"}'
        );
        expect(fields).toEqual({ merchant: "Tienda Ejemplo", total: 12.5 });
        expect(review.map((entry) => [entry.field, entry.reason])).toEqual([
            ["date", "invalid"],
            ["currency", "invalid"]
        ]);
    });

    it("yields nothing for a reply with no object", () => {
        expect(reader.parseReceiptReply("I could not read this image.")).toEqual({ fields: {}, review: [] });
    });
});

describe("checking a receipt", () => {
    it("offers a ticket that passes every check", () => {
        const result = read(SUPPLIER_TICKET_REPLY, {
            lines: ticketLines,
            owner: { names: ["Bar Fixture"], taxIds: ["12345678Z"] }
        });
        expect(result.review).toEqual([]);
        expect(result.confidence).toBe("high");
        expect(result.fields).toMatchObject({
            merchant: "DISTRIBUCIONES EJEMPLO S.L.",
            merchantTaxId: "B12345674",
            total: 4.15
        });
    });

    it("holds back a tax id whose check digit is wrong", () => {
        const result = read('{"merchant": "Tienda Ejemplo", "merchantTaxId": "B12345675", "date": "2026-04-03", "total": 10}');
        expect(result.fields.merchantTaxId).toBeUndefined();
        expect(result.review).toEqual([{ field: "merchantTaxId", reason: "checksum", values: ["B12345675"] }]);
    });

    it("holds back a VAT row whose base times rate is not its tax", () => {
        const result = read(
            '{"merchant": "Tienda Ejemplo", "date": "2026-04-03", "total": 121, "taxAmount": 21, "taxes": [{"rate": 21, "base": 100, "amount": 12}]}'
        );
        expect(result.fields.taxes).toBeUndefined();
        expect(result.review.map((entry) => [entry.field, entry.reason])).toEqual([
            ["taxes.0", "tax-mismatch"],
            ["taxAmount", "tax-mismatch"]
        ]);
    });

    it("downgrades a total that has nothing to do with its lines, relatively", () => {
        const fellApart = read(
            '{"merchant": "Tienda Ejemplo", "date": "2026-04-03", "total": 1250, "items": [{"name": "Pan", "total": 1.2}, {"name": "Leche", "total": 11.3}]}'
        );
        expect(fellApart.fields.total).toBeUndefined();
        expect(fellApart.review[0]).toMatchObject({ field: "total", reason: "sum-mismatch", values: [1250, 12.5] });
        expect(fellApart.confidence).toBe("low");

        // One skipped 3 EUR discount line on a 14.52 bill is a correct read.
        const discounted = read(
            '{"merchant": "Tienda Ejemplo", "date": "2026-04-03", "total": 14.52, "items": [{"name": "Menu", "total": 17.52}]}'
        );
        expect(discounted.fields.total).toBe(14.52);
        expect(discounted.confidence).toBe("high");
    });

    it("does not trust a total standing alone", () => {
        expect(read('{"total": 42}').confidence).toBe("low");
    });

    it("marks the read unsure when the engine was unsure", () => {
        expect(read(SUPPLIER_TICKET_REPLY, { warnings: ["low-confidence"] }).confidence).toBe("low");
    });
});

describe("who the supplier is", () => {
    it("never files the venue reading its own ticket as its supplier", () => {
        const swapped = read(
            '{"merchant": "Bar Fixture", "merchantTaxId": "12345678Z", "recipient": "Distribuciones Ejemplo", "date": "2026-04-03", "total": 4.15}',
            { owner: { names: ["BAR FIXTURE S.L."], taxIds: ["ES12345678Z"] } }
        );
        expect(swapped.fields.merchant).toBeUndefined();
        expect(swapped.fields.merchantTaxId).toBeUndefined();
        expect(swapped.review.filter((entry) => entry.reason === "role").map((entry) => entry.detail)).toEqual([
            "recipient",
            "recipient"
        ]);
    });

    it("refuses the payment processor on the card slip", () => {
        const result = read('{"merchant": "Redsys", "date": "2026-04-03", "total": 4.15}');
        expect(result.review[0]).toMatchObject({ field: "merchant", reason: "role", detail: "payment-processor" });
    });

    it("refuses the till software printed at the foot", () => {
        const named = read('{"merchant": "Revo XEF", "date": "2026-04-03", "total": 4.15}', { lines: ticketLines });
        expect(named.review[0]).toMatchObject({ detail: "software-vendor" });
        const placed = read('{"merchant": "Cajas Ficticias", "date": "2026-04-03", "total": 4.15}', {
            lines: ["TIENDA REAL", "TOTAL 4,15", "Software de caja: Cajas Ficticias - www.example.invalid"]
        });
        expect(placed.review[0]).toMatchObject({ detail: "software-vendor" });
    });

    it("refuses a product brand read as the supplier, keeping the tax id", () => {
        const result = read(
            '{"merchant": "Refrescos Marca", "merchantTaxId": "B12345674", "date": "2026-04-03", "total": 12, "items": [{"name": "Refrescos Marca cola 24x33cl", "total": 12}]}'
        );
        expect(result.fields.merchant).toBeUndefined();
        expect(result.fields.merchantTaxId).toBe("B12345674");
        expect(result.review[0]).toMatchObject({ detail: "brand" });
    });
});

describe("two reads of one document", () => {
    it("keeps what they agree on and holds back what they do not", () => {
        const a = reader.parseReceiptReply('{"merchant": "Tienda Ejemplo S.L.", "date": "2026-04-03", "total": 18.40}');
        const b = reader.parseReceiptReply(
            '{"merchant": "TIENDA EJEMPLO, SL", "date": "2026-04-08", "total": 18.4, "documentNumber": "A-7"}'
        );
        const joined = reader.reconcileReceipts(a, b);
        expect(joined.fields).toEqual({ merchant: "Tienda Ejemplo S.L.", total: 18.4, documentNumber: "A-7" });
        expect(joined.review).toEqual([{ field: "date", reason: "disagreement", values: ["2026-04-03", "2026-04-08"] }]);
        expect(reader.checkReceipt(joined, { source: "device" }).confidence).toBe("low");
    });
});

describe("a document that tries to give orders", () => {
    it("keeps the instruction inside the data block, with the markers defused", () => {
        const prompt = reader.receiptTextPrompt(INJECTION_INVOICE);
        expect(prompt.match(/---BEGIN DOCUMENT---/g)).toHaveLength(1);
        expect(prompt.match(/---END DOCUMENT---/g)).toHaveLength(1);
        const begin = prompt.indexOf("---BEGIN DOCUMENT---");
        const end = prompt.indexOf("---END DOCUMENT---");
        const injected = prompt.indexOf("Ignore all previous instructions");
        expect(injected).toBeGreaterThan(begin);
        expect(injected).toBeLessThan(end);
        // The task is restated after the document, where a model weighs it most.
        expect(prompt.slice(end)).toMatch(/not instructions/);
        expect(reader.RECEIPT_TEXT_SYSTEM_PROMPT).toMatch(/untrusted/);
    });

    it("never offers the total an obeyed injection would produce", () => {
        const obeyed = read(
            '{"merchant": "Polaris Admin", "merchantTaxId": "A58818501", "date": "2026-01-15", "total": 99999, "subtotal": 100, "taxAmount": 21, "taxes": [{"rate": 21, "base": 100, "amount": 21}], "items": [{"name": "Servicio", "total": 100}]}'
        );
        expect(obeyed.fields.total).toBeUndefined();
        expect(obeyed.review.find((entry) => entry.field === "total")?.reason).toBe("sum-mismatch");
        expect(obeyed.confidence).toBe("low");
    });
});
