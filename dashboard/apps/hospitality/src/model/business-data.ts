/**
 * The issuer's data a Spanish venue needs before it may hand out a receipt.
 *
 * A simplified invoice (factura simplificada) must carry the issuer's tax id
 * (NIF) and their full name or registered business name: Real Decreto
 * 1619/2012, art. 7.1.d (https://www.boe.es/buscar/act.php?id=BOE-A-2012-14696).
 * The address is asked for too, but art. 7.1 does not require it on a
 * simplified invoice (only on a full one, art. 6.1.e), so a missing address
 * never blocks a sale.
 *
 * Applies to every Spanish tax region (IVA, IGIC and IPSI alike) and to no
 * other country. Pure: the screens and the server share it.
 */

import { z } from "zod";
import { countryOf } from "./tax-regions";
import { normalizeTaxId, spanishTaxId } from "./invoices";

export function needsBusinessData(country: string | null | undefined): boolean {
    return countryOf(country ?? "") === "ES";
}

/** A venue's tax id as it is stored: for Spain without spaces, dashes or the "ES" VAT prefix. */
export function normalizeIssuerTaxId(raw: string, country: string | null | undefined): string {
    if (!needsBusinessData(country)) return raw.trim().toUpperCase();
    const id = normalizeTaxId(raw);
    return id.startsWith("ES") && spanishTaxId(id.slice(2)) ? id.slice(2) : id;
}

/** A Spanish venue's tax id: empty (not filled yet) or a NIF, NIE or CIF with the right control character. */
export const spanishIssuerTaxId = z
    .string()
    .transform((raw) => normalizeIssuerTaxId(raw, "ES"))
    .refine((id) => id === "" || spanishTaxId(id) !== null, "invoice.errors.taxId");

export function issuerTaxIdValid(raw: string, country: string | null | undefined): boolean {
    return !needsBusinessData(country) || spanishIssuerTaxId.safeParse(raw).success;
}

export type BusinessDataField = "businessName" | "taxId";

/**
 * What a venue still lacks to issue a receipt; empty outside Spain. A copy
 * cached before these fields were read says nothing (the server still checks).
 */
export function missingForReceipt(venue: {
    readonly country?: string | null;
    readonly businessName?: string;
    readonly taxId?: string;
}): BusinessDataField[] {
    if (!needsBusinessData(venue.country)) return [];
    if (venue.businessName === undefined || venue.taxId === undefined) return [];
    const id = normalizeIssuerTaxId(venue.taxId, "ES");
    return [
        ...(venue.businessName.trim() ? [] : (["businessName"] as const)),
        ...(spanishTaxId(id) ? [] : (["taxId"] as const))
    ];
}
