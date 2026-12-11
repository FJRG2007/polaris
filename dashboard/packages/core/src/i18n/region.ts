/**
 * The region numbers and money are written for, kept apart from the language
 * the interface is written in.
 *
 * The two are different settings where this has been solved: macOS and
 * Windows keep "Language" and "Region" as separate choices, and Google Sheets
 * takes currency and number formats from a locale that is not the account's
 * display language (support.google.com/docs/answer/58515). Somebody in Spain reading Polaris in
 * English still writes "12,50 €", not "€12.50".
 *
 * Pure: the browser's language list, its time zone and the interface language
 * are handed in, so the same answer is reached on the server that renders a
 * page and in the browser that hydrates it.
 */

import { COUNTRY_CODES, countryOfTimeZone } from "./time-zone-countries.js";

/** "Wherever this person is", worked out from what their browser says. */
export const AUTOMATIC_REGION = "auto";

const COUNTRIES: ReadonlySet<string> = new Set(COUNTRY_CODES);

/** The regions a person may pick, as ISO 3166-1 alpha-2 codes. */
export const REGION_CODES: readonly string[] = COUNTRY_CODES;

/** Whether a value is `auto` or a country Polaris knows. */
export function isRegion(value: unknown): value is string {
    return typeof value === "string" && (value === AUTOMATIC_REGION || COUNTRIES.has(value));
}

/** The country a language tag names ("es-ES" -> "ES"), or null when it names
 *  none or a group of countries ("es-419", "en"). */
export function regionOfTag(tag: string | null | undefined): string | null {
    if (!tag) return null;
    try {
        const region = new Intl.Locale(tag.replace(/_/g, "-")).region?.toUpperCase();
        return region && COUNTRIES.has(region) ? region : null;
    } catch {
        return null;
    }
}

/** What the browser says about where it is. Every field is optional: the
 *  server may only have some of them. */
export interface RegionSignals {
    /** The browser's languages, most wanted first - `navigator.languages`, or
     *  the same list as the `Accept-Language` header sends it. */
    readonly languages?: readonly string[] | null;
    /** The IANA zone the device's clock is in. */
    readonly timeZone?: string | null;
    /** The interface language, the last resort. */
    readonly language?: string | null;
}

/**
 * Where "automatic" puts somebody: the country they are in.
 *
 * The country of their time zone first (Europe/Madrid is Spain whatever
 * language the browser is in): a browser's language list often still says
 * "en-US" because that is how the system shipped, and it wrote "€12.50" for
 * somebody in Spain. Then the first browser language that names a country,
 * then the country the interface language implies (Spanish is Spain). "US"
 * when nothing says anything.
 */
export function detectRegion(signals: RegionSignals): string {
    const zoned = signals.timeZone ? countryOfTimeZone(signals.timeZone) : null;
    if (zoned) return zoned;
    for (const tag of signals.languages ?? []) {
        const region = regionOfTag(tag);
        if (region) return region;
    }
    return regionOfTag(signals.language) ?? likelyRegion(signals.language) ?? "US";
}

/** The country a bare language is most spoken in ("es" -> "ES"). */
function likelyRegion(language: string | null | undefined): string | null {
    if (!language) return null;
    try {
        return regionOfTag(new Intl.Locale(language).maximize().toString());
    } catch {
        return null;
    }
}

/** A chosen region, or the detected one when the choice is automatic (or is
 *  not a region at all, which is what a hand-made payload could hold). */
export function effectiveRegion(chosen: string | null | undefined, signals: RegionSignals): string {
    if (chosen && chosen !== AUTOMATIC_REGION && COUNTRIES.has(chosen)) return chosen;
    return detectRegion(signals);
}

const numberLocales = new Map<string, string>();

/**
 * The BCP 47 tag numbers and money are formatted with, for a reader of
 * `language` in `region`.
 *
 * When the region speaks the reader's language, that language as written there
 * ("en" in GB -> "en-GB", "es" in MX -> "es-MX"). Otherwise the region's own
 * language, because that is where its separators and symbol placement live:
 * "en" in ES formats as Spanish does, "12,50 €". Digits stay Latin in that case,
 * since the interface around them is written in a Latin script.
 *
 * `auto` and anything unknown read as the language's own country.
 */
export function numberLocaleFor(language: string, region: string | null | undefined): string {
    const country = region && COUNTRIES.has(region) ? region : likelyRegion(language) ?? regionOfTag(language);
    if (!country) return language;
    const key = `${language}|${country}`;
    const known = numberLocales.get(key);
    if (known) return known;
    let tag = language;
    try {
        const reader = new Intl.Locale(language).language;
        const local = new Intl.Locale(`und-${country}`).maximize();
        tag = local.language === reader ? `${reader}-${country}` : `${local.language}-${country}-u-nu-latn`;
        // A tag this runtime cannot format with falls back to the language.
        new Intl.NumberFormat(tag);
    } catch {
        tag = language;
    }
    numberLocales.set(key, tag);
    return tag;
}
