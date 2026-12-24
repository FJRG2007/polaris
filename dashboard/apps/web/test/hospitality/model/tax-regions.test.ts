/**
 * The country picker lists countries, and a country with more than one tax
 * territory asks which one (owner, 2026-12-07: "Canary Islands is not a
 * country"). Both are kept in the venue's one `country` code, so venues saved
 * before read exactly as they did.
 */

import { describe, expect, it } from "vitest";
import { presetFor } from "@polaris-app/hospitality/src/model/tax-presets";
import { PICKER_COUNTRIES, codeForCountry, countryOf, regionsOf, TAX_REGIONS } from "@polaris-app/hospitality/src/model/tax-regions";
import { currencyOptions } from "@polaris-app/hospitality/src/screens/place-fields";

describe("country and tax region", () => {
    it("lists every country once and no region as a country", () => {
        expect(PICKER_COUNTRIES).toContain("ES");
        expect(PICKER_COUNTRIES).toContain("PT");
        for (const code of PICKER_COUNTRIES) expect(code).not.toContain("-");
        expect(new Set(PICKER_COUNTRIES).size).toBe(PICKER_COUNTRIES.length);
    });

    it("reads a venue saved as a region as that country and that region", () => {
        expect(countryOf("ES-CN")).toBe("ES");
        expect(countryOf("es-ce")).toBe("ES");
        expect(countryOf("FR")).toBe("FR");
        expect(countryOf("")).toBe("");
        expect(regionsOf("ES-CN").map((r) => r.code)).toEqual(["ES", "ES-CN", "ES-CE"]);
        expect(regionsOf("FR")).toEqual([]);
    });

    it("names the tax each Spanish territory pays", () => {
        expect(Object.fromEntries(regionsOf("ES").map((r) => [r.code, r.tax]))).toEqual({ ES: "IVA", "ES-CN": "IGIC", "ES-CE": "IPSI" });
    });

    it("keeps the region when the country does not change, and starts a new country on its main territory", () => {
        expect(codeForCountry("ES", "ES-CN")).toBe("ES-CN");
        expect(codeForCountry("PT", "ES-CN")).toBe("PT");
        expect(codeForCountry("ES", "FR")).toBe("ES");
        expect(codeForCountry("FR", "ES")).toBe("FR");
        expect(codeForCountry("", "ES-CN")).toBe("");
    });

    it("stores codes the tax presets already know, so the rates still fill in", () => {
        for (const regions of Object.values(TAX_REGIONS)) {
            for (const region of regions) expect(presetFor(region.code).currency).toBe("EUR");
        }
        expect(presetFor("ES-CN").rates.standard).toBe(700);
    });
});

describe("the venue's currency picker", () => {
    it("offers Polaris' currencies named in the reader's language", () => {
        const options = currencyOptions("EUR", "es-ES");
        expect(options.find((o) => o.value === "EUR")?.label).toBe("EUR - euro");
        expect(options.some((o) => o.value === "USD")).toBe(true);
    });

    it("keeps a currency that is not on the list instead of changing it", () => {
        expect(currencyOptions("NZD", "en-US").at(-1)).toEqual({ value: "NZD", label: "NZD - New Zealand Dollar" });
        expect(currencyOptions("EUR", "en-US").filter((o) => o.value === "EUR")).toHaveLength(1);
    });
});
