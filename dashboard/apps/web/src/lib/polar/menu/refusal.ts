/**
 * A refused reference in the reader's words.
 *
 * Server-only.
 */

import { getTranslations } from "@/lib/i18n/request";
import type { MentionRefusal } from "@/lib/polar/menu/resolve";

export async function refusalSentence(code: MentionRefusal, label: string): Promise<string> {
    const t = await getTranslations("polar");
    return t(`menu.refused.${code}`, { name: label });
}
