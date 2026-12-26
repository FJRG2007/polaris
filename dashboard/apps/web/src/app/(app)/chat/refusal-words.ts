/**
 * What a refused send reads as on screen. The server's refusal is already in
 * the reader's language (`ChatRuleError` texts: slow mode, a mute, a file
 * limit); a refusal this page made itself because it cannot seal at all (plain
 * http, `secure-origin.ts`) is kept as a mark and said here.
 */

import type { useTranslations } from "@/components/i18n/i18n-provider";
import { INSECURE_ORIGIN_REASON, sealedRuntimeSupported } from "@/lib/chat/e2ee/secure-origin";
import { EDIT_UNOPENED_REASON } from "@/lib/chat/e2ee/sealed-refusals";

type Translate = ReturnType<typeof useTranslations<"chat">>;

export function cannotSealWords(t: Translate): string {
    return t(
        sealedRuntimeSupported() ? "sealedHere.insecureNotSent" : "sealedHere.unsupportedNotSent"
    );
}

export function refusalWords(reason: string, t: Translate): string {
    if (reason === INSECURE_ORIGIN_REASON) return cannotSealWords(t);
    if (reason === EDIT_UNOPENED_REASON) return t("sealedHere.editUnopened");
    return reason;
}
