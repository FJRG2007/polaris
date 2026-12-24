/**
 * Remote desktops' words in the browser, in the language the page is drawn in.
 */

import { useMemo } from "react";
import { hostUi } from "@polaris/app-host/client";
import { remoteDesktopsCatalogs } from "../../messages";
import type { RemoteDesktopsTranslator } from "../lib/i18n";

/** Stable while the language is: the screen's effects depend on it. */
export function useRemoteT(): RemoteDesktopsTranslator {
    const locale = hostUi.i18nProvider.useLocale();
    return useMemo(() => remoteDesktopsCatalogs.translator(locale, "remoteDesktops"), [locale]);
}

/** An action's `{ ok, error }` answer as a value or a thrown sentence. */
export async function unwrap<T extends { ok: boolean }>(call: () => Promise<T>, fallback: string): Promise<Extract<T, { ok: true }>> {
    let failure = fallback;
    const answer = await hostUi.runAction.runAction(call, (message) => {
        failure = message;
    });
    if (!answer) throw new Error(failure);
    if (!answer.ok) throw new Error((answer as unknown as { error: string }).error);
    return answer as Extract<T, { ok: true }>;
}
