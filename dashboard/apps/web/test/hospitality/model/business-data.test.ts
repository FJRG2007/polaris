/**
 * What a Spanish venue needs before it can issue a receipt (RD 1619/2012 art.
 * 7.1.d): the issuer's legal name and a NIF, NIE or CIF that checks out.
 */

import { describe, expect, it } from "vitest";
import { issuerTaxIdValid, missingForReceipt, normalizeIssuerTaxId, spanishIssuerTaxId } from "@polaris-app/hospitality/src/model/business-data";

describe("a venue's tax id", () => {
    it("is stored in capitals, without separators or the ES prefix", () => {
        expect(normalizeIssuerTaxId(" es-b 1234567.4 ", "ES")).toBe("B12345674");
        expect(spanishIssuerTaxId.parse("12345678-z")).toBe("12345678Z");
        expect(normalizeIssuerTaxId("x1234567l", "ES-CN")).toBe("X1234567L");
    });

    it("takes a NIF, NIE or CIF with the right control character only", () => {
        for (const id of ["12345678Z", "X1234567L", "B12345674"]) expect(issuerTaxIdValid(id, "ES")).toBe(true);
        for (const id of ["12345678A", "B12345670", "HELLO", "DE123456789"]) expect(issuerTaxIdValid(id, "ES")).toBe(false);
        expect(issuerTaxIdValid("", "ES")).toBe(true);
    });

    it("is not checked outside Spain", () => {
        expect(issuerTaxIdValid("anything 1", "FR")).toBe(true);
        expect(normalizeIssuerTaxId(" fr 12-3 ", "FR")).toBe("FR 12-3");
    });
});

describe("what a receipt still needs", () => {
    const venue = { country: "ES", businessName: "Bar Ejemplo SL", taxId: "B12345674" };

    it("is nothing for a complete venue, or for one outside Spain", () => {
        expect(missingForReceipt(venue)).toEqual([]);
        expect(missingForReceipt({ country: "PT", businessName: "", taxId: "" })).toEqual([]);
        expect(missingForReceipt({ country: "", businessName: "", taxId: "" })).toEqual([]);
    });

    it("names each missing or wrong field, in every Spanish tax region", () => {
        for (const country of ["ES", "ES-CN", "ES-CE"]) expect(missingForReceipt({ country, businessName: " ", taxId: "" })).toEqual(["businessName", "taxId"]);
        expect(missingForReceipt({ ...venue, taxId: "B12345670" })).toEqual(["taxId"]);
    });

    it("says nothing about a cached copy that never had the fields", () => {
        expect(missingForReceipt({ country: "ES" })).toEqual([]);
    });
});
