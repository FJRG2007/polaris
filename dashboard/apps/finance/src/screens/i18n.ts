/**
 * Finance's words, numbers and reads in the browser: the page's language, the
 * reader's own number style for money, and the one way a screen reads from the
 * server - the last answer painted at once from this tab's cache, refreshed in
 * the background (`hostUi.liveRead`).
 */

import { createContext, useCallback, useContext } from "react";
import { formatCents } from "../model/money";
import { financeCatalogs } from "../../messages";
import { hostUi } from "@polaris/app-host/client";
import type { FinanceTranslator } from "../lib/i18n";

export function useFinanceT(): FinanceTranslator {
    return financeCatalogs.translator(hostUi.i18nProvider.useLocale(), "finance", hostUi.i18nProvider.useClient());
}

/** Formats cents in their own currency, grouped the way the reader's language writes numbers. */
export function useMoney(): (amountCents: number, currency: string) => string {
    const locale = hostUi.i18nProvider.useLocale();
    return useCallback((amountCents: number, currency: string) => formatCents(amountCents, currency, locale), [locale]);
}

/** An action's `{ ok, error }` answer as a value, or a thrown sentence the screen shows. */
export async function unwrap<T extends { ok: boolean }>(call: () => Promise<T>, fallback: string): Promise<Extract<T, { ok: true }>> {
    let failure = fallback;
    const answer = await hostUi.runAction.runAction(call, (message) => {
        failure = message;
    });
    if (!answer) throw new Error(failure);
    if (!answer.ok) throw new Error((answer as unknown as { error: string }).error);
    return answer as Extract<T, { ok: true }>;
}

/** The shelf the page was drawn for ("user:<id>" or "org:<id>"), so a kept answer is never another shelf's. */
export const ShelfContext = createContext("");

/**
 * A screen's read: painted from the last answer this tab kept for this shelf,
 * then refreshed in the background, so switching shelves never paints the
 * other shelf's books even for a moment.
 */
export function useFinanceRead<T>(key: string, read: () => Promise<T>) {
    const shelf = useContext(ShelfContext);
    const load = useCallback(() => read(), [read]);
    return hostUi.liveRead.useLiveRead<T>({ load, cacheKey: `finance:${shelf}:${key}` });
}
