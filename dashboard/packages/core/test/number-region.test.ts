import { describe, expect, it } from "vitest";
import {
    createDisplayFormat,
    DISPLAY_DEFAULTS,
    parseDisplayPreferences,
    resolveDisplayPreferences,
    userDisplayPreferencesSchema
} from "../src/schemas/display.js";
import { formatCalculation } from "../src/calculate.js";
import { countryOfTimeZone } from "../src/i18n/time-zone-countries.js";
import { AUTOMATIC_REGION, detectRegion, effectiveRegion, numberLocaleFor } from "../src/i18n/region.js";

/** Intl separates a symbol with a no-break space; compare the visible text. */
function plain(text: string): string {
    return text.replace(/\s/g, " ");
}

/** An English interface, resolved for a browser with these signals. */
function money(signals: Parameters<typeof detectRegion>[0], chosen = AUTOMATIC_REGION): string {
    const region = effectiveRegion(chosen, { language: "en-US", ...signals });
    return plain(createDisplayFormat({ ...DISPLAY_DEFAULTS, language: "en-US", region }).currency(12.5));
}

describe("the region numbers are written for", () => {
    it("writes euros the Spanish way for a Spanish browser reading the English interface", () => {
        expect(money({ languages: ["es-ES", "es", "en"] })).toBe("12,50 €");
    });

    it("writes euros the US way for a US browser", () => {
        expect(money({ languages: ["en-US", "en"] })).toBe("€12.50");
    });

    it("goes by the country the clock is in before the browser's languages", () => {
        // A browser shipped in US English, in Spain: Spain, not the United States.
        expect(detectRegion({ languages: ["en-US", "en"], timeZone: "Europe/Madrid", language: "es-ES" })).toBe("ES");
        expect(money({ languages: ["en-US", "en"], timeZone: "Europe/Madrid" })).toBe("12,50 €");
        expect(detectRegion({ languages: ["es-ES"], timeZone: "America/Mexico_City", language: "es-ES" })).toBe("MX");
    });

    it("falls back to the time zone when the browser names no country", () => {
        expect(detectRegion({ languages: ["en", "fr"], timeZone: "Europe/Madrid", language: "en-US" })).toBe("ES");
        expect(money({ languages: ["en"], timeZone: "Atlantic/Canary" })).toBe("12,50 €");
        expect(countryOfTimeZone("Europe/Madrid")).toBe("ES");
        expect(countryOfTimeZone("UTC")).toBeNull();
    });

    it("falls back to the interface language when nothing else says", () => {
        expect(detectRegion({ language: "es-ES" })).toBe("ES");
        expect(detectRegion({ language: "en-US" })).toBe("US");
        expect(detectRegion({ languages: ["es-419"], timeZone: "Etc/UTC", language: "en-US" })).toBe("US");
    });

    it("lets an explicit choice win over what the browser says", () => {
        expect(money({ languages: ["es-ES"], timeZone: "Europe/Madrid" }, "US")).toBe("€12.50");
        expect(money({ languages: ["en-US"] }, "ES")).toBe("12,50 €");
        // A region the list does not have is not a choice.
        expect(effectiveRegion("ZZ", { languages: ["es-ES"] })).toBe("ES");
    });

    it("writes numbers in the reader's language where the region speaks it", () => {
        expect(numberLocaleFor("en-US", "GB")).toBe("en-GB");
        expect(numberLocaleFor("es-ES", "MX")).toBe("es-MX");
        expect(numberLocaleFor("en-US", "ES")).toBe("es-ES-u-nu-latn");
        expect(numberLocaleFor("en-US", AUTOMATIC_REGION)).toBe("en-US");
        // Latin digits for a reader of a Latin-script interface.
        expect(new Intl.NumberFormat(numberLocaleFor("en-US", "EG")).format(1234)).toMatch(/1.?234/);
    });

    it("leaves the language decide while automatic has not been resolved", () => {
        expect(plain(createDisplayFormat({ ...DISPLAY_DEFAULTS, language: "es-ES" }).currency(12.5))).toBe("12,50 €");
        expect(plain(createDisplayFormat(DISPLAY_DEFAULTS).currency(12.5))).toBe("€12.50");
        expect(createDisplayFormat({ ...DISPLAY_DEFAULTS, region: "DE" }).number(1234.5)).toBe("1.234,5");
    });
});

describe("the stored region", () => {
    it("is optional, so every blob stored before it still reads", () => {
        expect(parseDisplayPreferences(JSON.stringify({ currency: "USD", clock: "12h" }))).toEqual({
            currency: "USD",
            clock: "12h"
        });
        expect(resolveDisplayPreferences({}, {}).region).toBe(AUTOMATIC_REGION);
    });

    it("takes any case and keeps the rest of a blob when the region is unknown", () => {
        expect(userDisplayPreferencesSchema.parse({ region: " es " }).region).toBe("ES");
        expect(userDisplayPreferencesSchema.parse({ region: "Auto" }).region).toBe(AUTOMATIC_REGION);
        expect(parseDisplayPreferences(JSON.stringify({ region: "ZZ", currency: "USD" }))).toEqual({
            region: AUTOMATIC_REGION,
            currency: "USD"
        });
    });

    it("layers like every other preference: the user's over the platform's", () => {
        expect(resolveDisplayPreferences({ region: "DE" }, {}).region).toBe("DE");
        expect(resolveDisplayPreferences({ region: "DE" }, { region: "ES" }).region).toBe("ES");
    });
});

describe("the calculator", () => {
    it("writes an answer the region's way and keeps words in the language", () => {
        const answer = { value: 652.19, currency: "EUR", unit: null } as unknown as Parameters<typeof formatCalculation>[0];
        expect(plain(formatCalculation(answer, "en-US", "es-ES-u-nu-latn"))).toBe("652,19 €");
        expect(plain(formatCalculation(answer, "en-US"))).toBe("€652.19");
    });
});
