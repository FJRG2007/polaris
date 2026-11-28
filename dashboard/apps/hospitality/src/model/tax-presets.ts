/**
 * What a new venue starts with in its country: the currency, the tax classes
 * and their rates, whether menu prices include the tax (Europe) or have it
 * added on top (United States, Canada), and how cash totals are rounded where
 * the smallest coins are gone.
 *
 * Only rates taken from the tax authority are listed, and every country names
 * its source. A country (or a region with its own tax, like Ceuta and Melilla)
 * that is not listed starts with no rates at all: the manager types them in.
 * A rate is never guessed.
 *
 * Pure: the screen preselects from it, the server applies it.
 */

export const TAX_CLASSES = ["standard", "reduced", "reduced2", "superReduced", "zero"] as const;
export type TaxClass = (typeof TAX_CLASSES)[number];

/** Basis points per class: 2100 = 21 %. A class the country does not have is left out. */
export type TaxRates = Partial<Record<TaxClass, number>>;

export interface TaxPreset {
    readonly currency: string;
    readonly pricesIncludeTax: boolean;
    readonly rates: TaxRates;
    /** Cash totals round to this many cents (5 = to 0.05); 0 = to the cent. */
    readonly cashRoundingCents: number;
}

// EU_SOURCE below is the European Commission table "VAT rates applied in the Member States":
// https://taxation-customs.ec.europa.eu/taxation/vat/vat-directive/vat-rates_en

export const TAX_PRESETS = {
    // IVA. Agencia Tributaria (sede.agenciatributaria.gob.es), Ley 37/1992 arts. 90-91; EU table: EU_SOURCE.
    ES: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2100, reduced: 1000, superReduced: 400, zero: 0 }, cashRoundingCents: 0 },
    // Canary Islands: IGIC instead of IVA. Agencia Tributaria Canaria (gobiernodecanarias.org/tributos), Ley 4/2014: general 7, reducido 3, cero 0.
    "ES-CN": { currency: "EUR", pricesIncludeTax: true, rates: { standard: 700, reduced: 300, zero: 0 }, cashRoundingCents: 0 },
    // Ceuta and Melilla: IPSI, set by each city. Not listed: the manager types the rates.
    "ES-CE": { currency: "EUR", pricesIncludeTax: true, rates: {}, cashRoundingCents: 0 },
    // Mainland Portugal. Autoridade Tributaria (portaldasfinancas.gov.pt), CIVA art. 18; EU table: EU_SOURCE.
    PT: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2300, reduced: 1300, superReduced: 600, zero: 0 }, cashRoundingCents: 0 },
    // Madeira and the Azores have rates of their own: not listed.
    "PT-30": { currency: "EUR", pricesIncludeTax: true, rates: {}, cashRoundingCents: 0 },
    "PT-20": { currency: "EUR", pricesIncludeTax: true, rates: {}, cashRoundingCents: 0 },
    // France. impots.gouv.fr, CGI arts. 278-281; EU table: EU_SOURCE.
    FR: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2000, reduced: 1000, reduced2: 550, superReduced: 210, zero: 0 }, cashRoundingCents: 0 },
    // Italy. Agenzia delle Entrate (agenziaentrate.gov.it), DPR 633/1972; EU table: EU_SOURCE.
    IT: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2200, reduced: 1000, reduced2: 500, superReduced: 400, zero: 0 }, cashRoundingCents: 0 },
    // Germany. Bundesministerium der Finanzen, UStG section 12; EU table: EU_SOURCE.
    DE: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 1900, reduced: 700, zero: 0 }, cashRoundingCents: 0 },
    // Austria. Bundesministerium fuer Finanzen (bmf.gv.at), UStG 1994 section 10; EU table: EU_SOURCE.
    AT: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2000, reduced: 1300, reduced2: 1000, zero: 0 }, cashRoundingCents: 0 },
    // Netherlands. Belastingdienst; EU table: EU_SOURCE. Cash rounds to 5 cents (De Nederlandsche Bank, afrondingsregel).
    NL: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2100, reduced: 900, zero: 0 }, cashRoundingCents: 5 },
    // Belgium. SPF Finances (finances.belgium.be); EU table: EU_SOURCE. Cash rounds to 5 cents (law of 2019-05-26, from 2019-12-01).
    BE: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2100, reduced: 1200, reduced2: 600, zero: 0 }, cashRoundingCents: 5 },
    // Ireland. Revenue (revenue.ie, VAT rates database); EU table: EU_SOURCE. Cash rounding to 5 cents (Central Bank of Ireland, 2015).
    IE: { currency: "EUR", pricesIncludeTax: true, rates: { standard: 2300, reduced: 1350, reduced2: 900, zero: 0 }, cashRoundingCents: 5 },
    // Sweden. Skatteverket; EU table: EU_SOURCE. Cash rounds to whole kronor (no ore coins since 2010, Riksbank).
    SE: { currency: "SEK", pricesIncludeTax: true, rates: { standard: 2500, reduced: 1200, reduced2: 600, zero: 0 }, cashRoundingCents: 100 },
    // Denmark. Skattestyrelsen; EU table: EU_SOURCE. Cash rounds to 50 ore (Danmarks Nationalbank).
    DK: { currency: "DKK", pricesIncludeTax: true, rates: { standard: 2500, zero: 0 }, cashRoundingCents: 50 },
    // Finland: rates changed in 2024 and 2026, not listed. Cash rounds to 5 cents (Suomen Pankki).
    FI: { currency: "EUR", pricesIncludeTax: true, rates: {}, cashRoundingCents: 5 },
    // Norway. Skatteetaten (merverdiavgift); smallest coin 1 krone (Norges Bank).
    NO: { currency: "NOK", pricesIncludeTax: true, rates: { standard: 2500, reduced: 1500, reduced2: 1200, zero: 0 }, cashRoundingCents: 100 },
    // Switzerland. ESTV (estv.admin.ch, MWST-Steuersaetze from 2024); smallest coin 5 Rappen.
    CH: { currency: "CHF", pricesIncludeTax: true, rates: { standard: 810, reduced: 260, reduced2: 380, zero: 0 }, cashRoundingCents: 5 },
    // United Kingdom. https://www.gov.uk/guidance/rates-of-vat-on-different-goods-and-services
    GB: { currency: "GBP", pricesIncludeTax: true, rates: { standard: 2000, reduced: 500, zero: 0 }, cashRoundingCents: 0 },
    // Australia. ATO (ato.gov.au), GST 10 %. Cash rounds to 5 cents (Reserve Bank of Australia, no 1 and 2 cent coins since 1992).
    AU: { currency: "AUD", pricesIncludeTax: true, rates: { standard: 1000, zero: 0 }, cashRoundingCents: 5 },
    // New Zealand. Inland Revenue (ird.govt.nz), GST 15 %. Cash rounds to 10 cents (Reserve Bank of New Zealand, 2006).
    NZ: { currency: "NZD", pricesIncludeTax: true, rates: { standard: 1500, zero: 0 }, cashRoundingCents: 10 },
    // United States: sales tax is set by state, county and city, and added on top of menu prices. Not listed.
    US: { currency: "USD", pricesIncludeTax: false, rates: {}, cashRoundingCents: 0 },
    // Canada: GST/HST/PST by province, added on top. Not listed. Cash rounds to 5 cents (Royal Canadian Mint, penny withdrawn 2013).
    CA: { currency: "CAD", pricesIncludeTax: false, rates: {}, cashRoundingCents: 5 },
    // Mexico: currency only.
    MX: { currency: "MXN", pricesIncludeTax: true, rates: {}, cashRoundingCents: 0 }
} as const satisfies Readonly<Record<string, TaxPreset>>;

export type PresetCountry = keyof typeof TAX_PRESETS;

/** A country (or region) Polaris has no preset for: euro-free guesses are not made, the manager fills everything. */
export const EMPTY_PRESET: TaxPreset = { currency: "", pricesIncludeTax: true, rates: {}, cashRoundingCents: 0 };

/** Codes with a preset, for the country picker. */
export const PRESET_COUNTRIES = Object.keys(TAX_PRESETS) as PresetCountry[];

export function presetFor(country: string): TaxPreset {
    return (TAX_PRESETS as Readonly<Record<string, TaxPreset>>)[country] ?? EMPTY_PRESET;
}

/** Time zones that say more than a language does: the Canaries are in Spain but tax apart. */
const ZONE_COUNTRY: Readonly<Record<string, string>> = {
    "Atlantic/Canary": "ES-CN",
    "Europe/Madrid": "ES",
    "Africa/Ceuta": "ES-CE",
    "Europe/Lisbon": "PT",
    "Atlantic/Madeira": "PT-30",
    "Atlantic/Azores": "PT-20",
    "Europe/Paris": "FR",
    "Europe/Rome": "IT",
    "Europe/Berlin": "DE",
    "Europe/Vienna": "AT",
    "Europe/Amsterdam": "NL",
    "Europe/Brussels": "BE",
    "Europe/Dublin": "IE",
    "Europe/Stockholm": "SE",
    "Europe/Copenhagen": "DK",
    "Europe/Helsinki": "FI",
    "Europe/Oslo": "NO",
    "Europe/Zurich": "CH",
    "Europe/London": "GB",
    "Australia/Sydney": "AU",
    "Australia/Melbourne": "AU",
    "Australia/Brisbane": "AU",
    "Australia/Perth": "AU",
    "Australia/Adelaide": "AU",
    "Pacific/Auckland": "NZ",
    "America/Mexico_City": "MX",
    "America/Toronto": "CA",
    "America/Vancouver": "CA",
    "America/Montreal": "CA",
    "America/Edmonton": "CA",
    "America/Winnipeg": "CA",
    "America/Halifax": "CA",
    "America/New_York": "US",
    "America/Chicago": "US",
    "America/Denver": "US",
    "America/Phoenix": "US",
    "America/Los_Angeles": "US",
    "America/Anchorage": "US",
    "Pacific/Honolulu": "US"
};

/**
 * The country to preselect: the time zone first (the instance's display
 * preference, else the browser's), then the region of the language
 * ("es-ES" -> ES). Answers "" when neither says anything.
 */
export function detectCountry(signals: { timeZone?: string | null; locales?: readonly string[] }): string {
    const zone = signals.timeZone ? ZONE_COUNTRY[signals.timeZone] : undefined;
    if (zone) return zone;
    for (const locale of signals.locales ?? []) {
        const region = /^[a-z]{2,3}[-_]([A-Z]{2})\b/i.exec(locale)?.[1]?.toUpperCase();
        if (region) return region;
    }
    return "";
}

/** The rate a product pays at a venue: its class's rate there, else the rate the product was saved with. */
export function effectiveRate(product: { taxClass: string | null; taxRateBp: number }, rates: TaxRates | null): number {
    const own = product.taxClass && rates ? rates[product.taxClass as TaxClass] : undefined;
    return typeof own === "number" ? own : product.taxRateBp;
}

/** A stored rates column read total: anything unreadable or out of range is dropped. */
export function readRates(raw: unknown): TaxRates | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const out: TaxRates = {};
    for (const key of TAX_CLASSES) {
        const value = (raw as Record<string, unknown>)[key];
        if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000) out[key] = value;
    }
    return out;
}
