/**
 * Where an LG ThinQ account is served from, by the country it was made in.
 *
 * LG's ThinQ Connect API answers on one of three regional hosts
 * (`https://api-<region>.lgthinq.com`), and which one is decided by the
 * account's country. The table is LG's own, from the country list in their
 * official ThinQ Connect SDK (github.com/thinq-connect, Apache-2.0): a country
 * that is not listed here is one ThinQ Connect does not serve.
 *
 * Pure and client-safe: the connect form lists these countries.
 */

export type ThinqRegion = "kic" | "aic" | "eic";

const BY_REGION: Readonly<Record<ThinqRegion, readonly string[]>> = {
    kic: [
        "AU", "BD", "CN", "HK", "ID", "IN", "JP", "KH", "KR", "LA", "LK", "MM", "MY", "NP",
        "NZ", "PH", "SG", "TH", "TW", "VN"
    ],
    aic: [
        "AG", "AR", "AW", "BB", "BO", "BR", "BS", "BZ", "CA", "CL", "CO", "CR", "CU", "DM",
        "DO", "EC", "GD", "GT", "GY", "HN", "HT", "JM", "KN", "LC", "MX", "NI", "PA", "PE",
        "PR", "PY", "SR", "SV", "TT", "US", "UY", "VC", "VE"
    ],
    eic: [
        "AE", "AF", "AL", "AM", "AO", "AT", "AZ", "BA", "BE", "BF", "BG", "BH", "BJ", "BY",
        "CD", "CF", "CG", "CH", "CI", "CM", "CV", "CY", "CZ", "DE", "DJ", "DK", "DZ", "EE",
        "EG", "ES", "ET", "FI", "FR", "GA", "GB", "GE", "GH", "GM", "GN", "GQ", "GR", "HR",
        "HU", "IE", "IL", "IQ", "IR", "IS", "IT", "JO", "KE", "KG", "KW", "KZ", "LB", "LR",
        "LT", "LU", "LV", "LY", "MA", "MD", "ME", "MK", "ML", "MR", "MT", "MU", "MW", "NE",
        "NG", "NL", "NO", "OM", "PK", "PL", "PS", "PT", "QA", "RO", "RS", "RU", "RW", "SA",
        "SD", "SE", "SI", "SK", "SL", "SN", "SO", "ST", "SY", "TD", "TG", "TN", "TR", "TZ",
        "UA", "UG", "UZ", "XK", "YE", "ZA", "ZM"
    ]
};

/** Every country ThinQ Connect serves, by ISO 3166-1 alpha-2 code. */
export const THINQ_COUNTRIES: readonly string[] = Object.values(BY_REGION).flat();

/** The region a country's accounts are served from, or null for a country
 *  ThinQ Connect does not serve. */
export function thinqRegion(country: string): ThinqRegion | null {
    const code = country.trim().toUpperCase();
    for (const [region, countries] of Object.entries(BY_REGION) as [ThinqRegion, readonly string[]][]) {
        if (countries.includes(code)) return region;
    }
    return null;
}
