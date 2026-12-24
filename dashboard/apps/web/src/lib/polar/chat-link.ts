/**
 * The address that opens a new Polar chat on one model, and the reading of it.
 * Client-safe: the chat page reads it once and strips it from the address.
 */

import { modelChoiceSchema, type ModelChoice } from "@/lib/polar/shared";

export const CHAT_MODEL_PARAM = "model";

/** `/polar?new=1&model=<provider>/<model id>`. */
export function polarChatHref(provider: string, model: string): string {
    return `/polar?new=1&${CHAT_MODEL_PARAM}=${encodeURIComponent(`${provider}/${model}`)}`;
}

/** The choice a `model` parameter names, or null when it is not one. A model id
 *  may hold slashes, so only the first one separates the provider. */
export function modelFromAddress(raw: string | null): ModelChoice | null {
    if (!raw) return null;
    const cut = raw.indexOf("/");
    if (cut < 1) return null;
    const parsed = modelChoiceSchema.safeParse({ provider: raw.slice(0, cut), model: raw.slice(cut + 1) });
    return parsed.success ? parsed.data : null;
}
