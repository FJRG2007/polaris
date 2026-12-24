/**
 * Where a venue pays its taxes, as two choices instead of one list that mixed
 * countries with parts of them (the Canary Islands are not a country): the
 * country, and - only where a country has more than one tax territory - the
 * tax region inside it. Spain: the Peninsula and the Balearic Islands pay IVA,
 * the Canary Islands IGIC, Ceuta and Melilla IPSI. Portugal: the mainland,
 * Madeira and the Azores each have their own IVA rates.
 *
 * Both choices are kept in the one `country` column a venue already has, as
 * the ISO 3166 code of the narrower one ("ES", "ES-CN", "PT-30"), so every
 * venue saved before this reads the same and nothing is migrated: "ES-CN" is
 * Spain, Canary Islands.
 *
 * Pure.
 */

import { PRESET_COUNTRIES, type PresetCountry } from "./tax-presets";

/** One tax territory of a country, and the tax its sales pay there. */
export interface TaxRegion {
    readonly code: RegionCode;
    /** The name of the sales tax charged there: shown beside the region. */
    readonly tax: string;
}

/** Every code a region can be stored as. */
export const REGION_CODES = ["ES", "ES-CN", "ES-CE", "PT", "PT-30", "PT-20"] as const;
export type RegionCode = (typeof REGION_CODES)[number];

/** Countries with more than one tax territory; the first is the default (the country's own code). */
export const TAX_REGIONS: Readonly<Record<string, readonly TaxRegion[]>> = {
    ES: [
        { code: "ES", tax: "IVA" },
        { code: "ES-CN", tax: "IGIC" },
        { code: "ES-CE", tax: "IPSI" }
    ],
    PT: [
        { code: "PT", tax: "IVA" },
        { code: "PT-30", tax: "IVA" },
        { code: "PT-20", tax: "IVA" }
    ]
};

/** The country of a stored code: "ES-CN" -> "ES"; "" stays "". */
export function countryOf(code: string): string {
    return code.trim().toUpperCase().split("-")[0] ?? "";
}

/** The tax regions of a country; empty where the whole country taxes alike. */
export function regionsOf(country: string): readonly TaxRegion[] {
    return TAX_REGIONS[countryOf(country)] ?? [];
}

/**
 * The code to store when the country picker moves to `country`: the region a
 * venue already had when it stays in the same country, else the country's
 * main territory.
 */
export function codeForCountry(country: string, current: string): string {
    if (country === "") return "";
    if (countryOf(current) === country && regionsOf(country).some((r) => r.code === current.trim().toUpperCase())) return current.trim().toUpperCase();
    return regionsOf(country)[0]?.code ?? country;
}

/** Countries the picker lists: each once, never a region. */
export const PICKER_COUNTRIES = [...new Set(PRESET_COUNTRIES.map(countryOf))] as PickerCountry[];
export type PickerCountry = Exclude<PresetCountry, `${string}-${string}`>;
