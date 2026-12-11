/**
 * Full invoices, the pure part: a Spanish NIF, NIE or CIF is held to its
 * control character and an EU VAT number to its shape; the series reads
 * "F2026-000001"; the window to ask from the receipt closes at the end of the
 * month after paying unless the venue says otherwise; the invoice carries the
 * check's own lines and tax per rate; a rectifying invoice shares what went
 * back over the rates, never more than is left; the paper is a valid ticket
 * document and the book has a row per invoice and rate.
 */

import { describe, expect, it } from "vitest";
import {
    canRequest,
    invoiceBook,
    invoiceDraft,
    invoiceNumber,
    invoiceTicket,
    lastRequestDay,
    leftByRate,
    normalizeTaxId,
    rectifyingDraft,
    rectifyingPrefix,
    requestDeadline,
    seriesKey,
    spanishTaxId,
    taxIdKind,
    type BookWords,
    type InvoiceView
} from "@polaris-app/hospitality/src/model/invoices";
import { customerInput, customerProblem } from "@polaris-app/hospitality/src/model/invoice-schemas";
import { ticketDocumentSchema } from "@polaris-app/hospitality/src/model/print-contract";

describe("Spanish tax ids", () => {
    it("takes a DNI, a NIE and a K/L/M NIF with the right letter", () => {
        expect(spanishTaxId("12345678Z")).toBe("nif");
        expect(spanishTaxId("X1234567L")).toBe("nie");
        expect(spanishTaxId("Y1234567X")).toBe("nie");
        expect(spanishTaxId("Z1234567R")).toBe("nie");
        expect(spanishTaxId("K1234567L")).toBe("nif");
    });

    it("refuses the same numbers with another letter", () => {
        expect(spanishTaxId("12345678A")).toBeNull();
        expect(spanishTaxId("X1234567A")).toBeNull();
        expect(spanishTaxId("1234567Z")).toBeNull();
    });

    it("checks a CIF's control as a digit, a letter, or either, as its first letter says", () => {
        expect(spanishTaxId("B12345674")).toBe("cif");
        expect(spanishTaxId("B1234567D")).toBeNull(); // a company (B) carries a digit
        expect(spanishTaxId("Q2826000H")).toBe("cif");
        expect(spanishTaxId("Q28260008")).toBeNull(); // a public body (Q) carries a letter
        expect(spanishTaxId("G12345674")).toBe("cif");
        expect(spanishTaxId("G1234567D")).toBe("cif");
        expect(spanishTaxId("B12345675")).toBeNull();
    });

    it("normalizes what a person types: spaces, dots, dashes and lower case", () => {
        expect(normalizeTaxId(" b-12.345 674 ")).toBe("B12345674");
        expect(taxIdKind("12.345.678-z", "ES")).toBe("nif");
    });
});

describe("tax id for a customer", () => {
    it("takes a Spanish id with its ES prefix", () => {
        expect(taxIdKind("ESB12345674", "ES")).toBe("cif");
        expect(taxIdKind("ES12345678Z", "FR")).toBe("nif");
    });

    it("takes an EU VAT number by its shape, wherever the customer is", () => {
        expect(taxIdKind("FR40303265045", "FR")).toBe("vat");
        expect(taxIdKind("DE123456789", "ES")).toBe("vat");
        expect(taxIdKind("NL123456789B01", "NL")).toBe("vat");
    });

    it("refuses a mistyped Spanish id even for a customer abroad", () => {
        expect(taxIdKind("12345678A", "FR")).toBeNull();
        expect(taxIdKind("ESB12345675", "ES")).toBeNull();
    });

    it("refuses anything else for a customer in Spain, and takes a short code elsewhere", () => {
        expect(taxIdKind("ABC123", "ES")).toBeNull();
        expect(taxIdKind("123456789", "US")).toBe("other");
        expect(taxIdKind("!!", "US")).toBeNull();
    });

    it("is what the customer form checks, with a key the screen translates", () => {
        const good = { name: "Bar SL", taxId: "b12345674", address: "Calle Mayor 1", postcode: "28013", city: "Madrid", country: "es" };
        const parsed = customerInput.parse(good);
        expect(parsed.taxId).toBe("B12345674");
        expect(parsed.country).toBe("ES");
        expect(customerProblem({ ...good, taxId: "B12345675" })).toBe("invoice.errors.taxId");
        expect(customerProblem({ ...good, postcode: "2801" })).toBe("invoice.errors.postcode");
        expect(customerProblem({ ...good, country: "FR", postcode: "75001", taxId: "FR40303265045" })).toBeNull();
        expect(customerProblem({ ...good, email: "nope" })).toBe("invoice.errors.email");
        expect(customerProblem({ ...good, name: " " })).toBe("invoice.errors.name");
    });
});

describe("series", () => {
    it("numbers per prefix and year in six digits, with a separate counter for rectifying invoices", () => {
        expect(invoiceNumber("F", 2026, 1)).toBe("F2026-000001");
        expect(invoiceNumber(rectifyingPrefix("F"), 2026, 12)).toBe("FR2026-000012");
        expect(seriesKey("v1", "full", 2026)).toBe("v1:invoice:2026");
        expect(seriesKey("v1", "rectifying", 2026)).toBe("v1:invoice-r:2026");
        expect(seriesKey("v1", "full", 2026)).not.toBe("v1:ticket:2026");
    });
});

describe("window to ask from the receipt", () => {
    const zone = "Europe/Madrid";

    it("closes by default at the end of the month after paying, in the venue's zone", () => {
        const paid = new Date("2026-11-15T12:00:00Z");
        expect(requestDeadline(paid, null, zone)?.toISOString()).toBe("2026-12-31T23:00:00.000Z");
        expect(lastRequestDay(paid, null, zone)).toBe("2026-12-31");
        expect(canRequest(paid, null, zone, new Date("2026-12-31T22:59:00Z"))).toBe(true);
        expect(canRequest(paid, null, zone, new Date("2026-12-31T23:00:00Z"))).toBe(false);
    });

    it("rolls over the year, and counts a late-night sale on the local day", () => {
        expect(requestDeadline(new Date("2026-12-20T20:00:00Z"), undefined, zone)?.toISOString()).toBe("2027-01-31T23:00:00.000Z");
        // 00:30 on 1 December in Madrid is still 30 November in UTC.
        expect(lastRequestDay(new Date("2026-11-30T23:30:00Z"), null, zone)).toBe("2027-01-31");
    });

    it("follows the venue's own days, and none at all when it says 0", () => {
        const paid = new Date("2026-11-15T12:00:00Z");
        expect(requestDeadline(paid, 7, zone)?.toISOString()).toBe("2026-11-22T12:00:00.000Z");
        expect(requestDeadline(paid, 0, zone)).toBeNull();
        expect(canRequest(paid, 0, zone, paid)).toBe(false);
        expect(canRequest(null, null, zone)).toBe(false);
    });
});

const line = (over: Record<string, unknown>) => ({ id: "l", name: "Paella", quantity: 1, unitPrice: 1500, taxRateBp: 1000, modifiers: [], discount: null, status: "served", ...over });

describe("the invoice of a check", () => {
    it("carries the lines as charged and the tax per rate, adding up to the check's total", () => {
        const draft = invoiceDraft({
            lines: [line({ quantity: 2 }), line({ id: "w", name: "Rioja", unitPrice: 2000, taxRateBp: 2100, modifiers: [{ name: "Large", price: 0 }] }), line({ id: "v", status: "void" })],
            discount: null,
            taxIncluded: true,
            serviceBp: 0
        });
        expect(draft.total).toBe(5000);
        expect(draft.lines.map((l) => l.name)).toEqual(["Paella", "Rioja (Large)"]);
        expect(draft.lines[0]).toMatchObject({ quantity: 2, unitPrice: 1500, unitNet: 1364, total: 3000, taxRateBp: 1000 });
        expect(draft.taxes).toEqual([
            { rateBp: 2100, base: 1653, amount: 347 },
            { rateBp: 1000, base: 2727, amount: 273 }
        ]);
        expect(draft.taxes.reduce((s, x) => s + x.base + x.amount, 0)).toBe(draft.total);
    });

    it("takes the check's discount off each rate in proportion and lists it", () => {
        const draft = invoiceDraft({
            lines: [line({ quantity: 2 }), line({ id: "w", unitPrice: 2000, taxRateBp: 2100 })],
            discount: { kind: "percent", value: 1000, reason: "Regular" },
            taxIncluded: true,
            serviceBp: 0
        });
        expect(draft.total).toBe(4500);
        expect(draft.adjustments).toEqual([{ kind: "discount", label: "Regular", amount: -500 }]);
        expect(draft.taxes.map((x) => x.base + x.amount)).toEqual([1800, 2700]);
    });

    it("adds the tax on top for a venue whose prices exclude it", () => {
        const draft = invoiceDraft({ lines: [line({ unitPrice: 1000, taxRateBp: 2100 })], discount: null, taxIncluded: false, serviceBp: 0 });
        expect(draft.lines[0]?.unitNet).toBe(1000);
        expect(draft.taxes).toEqual([{ rateBp: 2100, base: 1000, amount: 210 }]);
        expect(draft.total).toBe(1210);
    });

    it("charges a set menu as its own line, its dishes left off", () => {
        const set = line({ id: "set", unitPrice: 1450, taxRateBp: 1000 });
        const dish = { ...line({ id: "dish", unitPrice: 0, taxRateBp: 1000 }), setOf: "set" };
        const draft = invoiceDraft({ lines: [set, dish], discount: null, taxIncluded: true, serviceBp: 0 });
        expect(draft.lines).toHaveLength(1);
        expect(draft.total).toBe(1450);
    });

    it("keeps a 0 % line in its own rate", () => {
        const draft = invoiceDraft({ lines: [line({ unitPrice: 500, taxRateBp: 0 }), line({ id: "b", unitPrice: 1100, taxRateBp: 400 })], discount: null, taxIncluded: true, serviceBp: 0 });
        expect(draft.taxes).toEqual([
            { rateBp: 400, base: 1058, amount: 42 },
            { rateBp: 0, base: 500, amount: 0 }
        ]);
    });
});

describe("rectifying invoices", () => {
    const taxes = [
        { rateBp: 2100, base: 1653, amount: 347 },
        { rateBp: 1000, base: 2727, amount: 273 }
    ];

    it("shares an amount over what each rate holds, negative", () => {
        const draft = rectifyingDraft({ amount: 1000, left: leftByRate(taxes, []) });
        expect(draft?.total).toBe(-1000);
        expect(draft?.taxes).toEqual([
            { rateBp: 2100, base: -331, amount: -69 },
            { rateBp: 1000, base: -545, amount: -55 }
        ]);
        expect(draft?.lines.every((l) => l.name === "" && l.total < 0)).toBe(true);
    });

    it("puts lines given back on their own rate", () => {
        const draft = rectifyingDraft({ amount: 1500, left: leftByRate(taxes, []), given: new Map([[1000, 1500]]) });
        expect(draft?.taxes).toEqual([{ rateBp: 1000, base: -1364, amount: -136 }]);
    });

    it("never corrects more than the invoice has left, and nothing once it is all given back", () => {
        const earlier = [{ rateBp: 2100, base: -1653, amount: -347 }];
        const left = leftByRate(taxes, earlier);
        expect(left.get(2100)).toBe(0);
        const draft = rectifyingDraft({ amount: 9999, left });
        expect(draft?.total).toBe(-3000);
        expect(draft?.taxes.map((x) => x.rateBp)).toEqual([1000]);
        expect(rectifyingDraft({ amount: 100, left: leftByRate(taxes, [...earlier, { rateBp: 1000, base: -2727, amount: -273 }]) })).toBeNull();
        expect(rectifyingDraft({ amount: 0, left: leftByRate(taxes, []) })).toBeNull();
    });
});

const invoice: InvoiceView = {
    id: "i1",
    kind: "full",
    number: "F2026-000001",
    issuedAt: "2026-11-28T21:00:00.000Z",
    replacesTicketNo: "T2026-000041",
    correctsNumber: null,
    customer: { name: "Acme SL", taxId: "B12345674", address: "Calle Mayor 1", postcode: "28013", city: "Madrid", country: "ES", email: "" },
    seller: { name: "Bar Pepe", businessName: "Pepe Hostelería SL", taxId: "B87654321", address: "Plaza 2\n28001 Madrid" },
    lines: [{ name: "Paella", quantity: 2, unitPrice: 1500, unitNet: 1364, total: 3000, taxRateBp: 1000 }],
    adjustments: [],
    taxes: [{ rateBp: 1000, base: 2727, amount: 273 }],
    total: 3000,
    currency: "EUR",
    token: "t".repeat(32),
    via: "staff"
};

const words = {
    fullTitle: "INVOICE",
    rectifyingTitle: "RECTIFYING INVOICE",
    number: "Invoice no.",
    date: "Date",
    replaces: "Replaces ticket",
    rectifies: "Rectifies",
    customer: "Customer",
    taxId: "Tax ID",
    givenBack: "Amount given back",
    discount: "Discount",
    service: "Service",
    tax: (rate: string) => `VAT ${rate}`
};

describe("the paper", () => {
    it("is a valid ticket document naming the seller, the customer and the ticket it replaces", () => {
        const doc = ticketDocumentSchema.parse(invoiceTicket({ invoice, locale: "en-US", words, qr: "https://x.test/hospitality-link/f/abc" }));
        expect(doc.header.map((h) => h.text)).toEqual(["Pepe Hostelería SL", "Bar Pepe", "B87654321", "Plaza 2", "28001 Madrid", "INVOICE"]);
        expect(doc.meta).toEqual(expect.arrayContaining([
            { label: "Invoice no.", value: "F2026-000001" },
            { label: "Replaces ticket", value: "T2026-000041" },
            { label: "Customer", value: "Acme SL" },
            { label: "Tax ID", value: "B12345674" }
        ]));
        expect(doc.totals?.taxes).toEqual([{ label: "VAT 10%", rateBp: 1000, base: 2727, amount: 273 }]);
        expect(doc.totals?.total).toBe(3000);
        expect(doc.openDrawer).toBe(false);
        expect(doc.qr).toContain("/hospitality-link/f/");
    });

    it("titles a rectifying invoice as one and names the invoice it corrects", () => {
        const doc = invoiceTicket({ invoice: { ...invoice, kind: "rectifying", number: "FR2026-000001", correctsNumber: "F2026-000001", lines: [{ name: "", quantity: 1, unitPrice: -500, unitNet: -455, total: -500, taxRateBp: 1000 }], total: -500 }, locale: "en-US", words });
        expect(doc.header?.at(-1)?.text).toBe("RECTIFYING INVOICE");
        expect(doc.meta).toEqual(expect.arrayContaining([{ label: "Rectifies", value: "F2026-000001" }]));
        expect(doc.lines?.[0]?.name).toBe("Amount given back");
    });
});

describe("the book of invoices issued", () => {
    const bookWords: BookWords = {
        sheet: "Invoices issued",
        date: "Date",
        number: "Number",
        kindHeading: "Type",
        kind: (k) => (k === "full" ? "Full" : "Rectifying"),
        replaces: "Replaces",
        customer: "Customer",
        taxId: "Tax ID",
        country: "Country",
        base: "Tax base",
        rate: "VAT %",
        tax: "VAT",
        total: "Total"
    };

    it("has a row per invoice and rate, dated in the venue's zone, amounts in cents", () => {
        const sheet = invoiceBook(
            [
                { number: "F2026-000001", kind: "full", issuedAt: "2026-11-30T23:30:00.000Z", replaces: "T2026-000041", customerName: "Acme SL", customerTaxId: "B12345674", customerCountry: "ES", taxes: [{ rateBp: 2100, base: 1653, amount: 347 }, { rateBp: 1000, base: 2727, amount: 273 }], total: 5000 },
                { number: "FR2026-000001", kind: "rectifying", issuedAt: "2026-12-02T10:00:00.000Z", replaces: "F2026-000001", customerName: "Acme SL", customerTaxId: "B12345674", customerCountry: "ES", taxes: [], total: 0 }
            ],
            bookWords,
            "Europe/Madrid"
        );
        expect(sheet.header).toEqual(["Date", "Number", "Type", "Replaces", "Customer", "Tax ID", "Country", "Tax base", "VAT %", "VAT", "Total"]);
        expect(sheet.rows).toHaveLength(3);
        expect(sheet.rows[0]).toEqual(["2026-12-01", "F2026-000001", "Full", "T2026-000041", "Acme SL", "B12345674", "ES", { cents: 1653 }, 21, { cents: 347 }, { cents: 2000 }]);
        expect(sheet.rows[2]?.[2]).toBe("Rectifying");
    });
});
