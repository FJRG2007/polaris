/**
 * The customer form's words from the app's catalog, for the till (in the
 * browser) and for the guest's receipt page (on the server, handed down).
 * No directive: both sides import it.
 */

import type { HospitalityTranslator } from "../lib/i18n";
import type { CustomerWords } from "./invoice-fields";

const ERRORS = ["name", "taxId", "address", "postcode", "city", "email", "check"] as const;

export function customerWords(t: HospitalityTranslator): CustomerWords {
    return {
        name: t("invoice.fields.name"),
        taxId: t("invoice.fields.taxId"),
        address: t("invoice.fields.address"),
        postcode: t("invoice.fields.postcode"),
        city: t("invoice.fields.city"),
        country: t("invoice.fields.country"),
        email: t("invoice.fields.email"),
        errors: Object.fromEntries(ERRORS.map((k) => [`invoice.errors.${k}`, t(`invoice.errors.${k}`)]))
    };
}
