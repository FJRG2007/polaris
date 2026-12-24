/**
 * Finance's words on the server: the reader's language from the host, the
 * messages from the app's own catalogs. See dashboard/docs/i18n.md.
 */

import { host } from "@polaris/app-host";
import { DEFAULT_LOCALE, type Locale, type Translator } from "@polaris/core";
import { financeCatalogs, type FinanceKey } from "../../messages";

export type FinanceTranslator = Translator<FinanceKey>;

/** The translator for whoever is reading this request. */
export async function financeT(): Promise<FinanceTranslator> {
    return financeCatalogs.translator(
        await host.i18nRequest.getLocale(),
        "finance",
        await host.i18nRequest.getClient()
    );
}

/** The translator for one account, with no request around it - a notification.
 *  When the account's language cannot be looked up it says it in the source one. */
export async function financeTFor(userId: string): Promise<{ t: FinanceTranslator; locale: Locale }> {
    try {
        const locale = await host.i18nLocaleService.getUserLocale(userId);
        return { t: financeCatalogs.translator(locale, "finance"), locale };
    } catch {
        return { t: financeCatalogs.translator(DEFAULT_LOCALE, "finance"), locale: DEFAULT_LOCALE };
    }
}
