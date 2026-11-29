/**
 * Hospitality' words on the server: the reader's language from the host, the
 * messages from the app's own catalogs. See dashboard/docs/i18n.md.
 */

import { host } from "@polaris/app-host";
import { DEFAULT_LOCALE, type Locale, type Translator } from "@polaris/core";
import { hospitalityCatalogs, type HospitalityKey } from "../../messages";

export type HospitalityTranslator = Translator<HospitalityKey>;

/** The translator for whoever is reading this request. */
export async function hospitalityT(): Promise<HospitalityTranslator> {
    return hospitalityCatalogs.translator(
        await host.i18nRequest.getLocale(),
        "hospitality",
        await host.i18nRequest.getClient()
    );
}

/** The translator for one account, with no request around it - a notification.
 *  When the account's language cannot be looked up it says it in the source one. */
export async function hospitalityTFor(userId: string): Promise<{ t: HospitalityTranslator; locale: Locale }> {
    try {
        const locale = await host.i18nLocaleService.getUserLocale(userId);
        return { t: hospitalityCatalogs.translator(locale, "hospitality"), locale };
    } catch {
        return { t: hospitalityCatalogs.translator(DEFAULT_LOCALE, "hospitality"), locale: DEFAULT_LOCALE };
    }
}
