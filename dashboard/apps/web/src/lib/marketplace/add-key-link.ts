/**
 * The address that opens the AI providers screen with the key dialog on one
 * provider, and the reading of it. Client-safe: the providers screen reads it
 * once and strips it from the address.
 */

import { AI_PROVIDERS_PAGE } from "@/lib/connections/hub-href";

export const ADD_KEY_PARAM = "addKey";
const SLUG = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** `/polar/settings/providers?addKey=<provider>`. */
export function addKeyHref(provider: string): string {
    return `${AI_PROVIDERS_PAGE}?${ADD_KEY_PARAM}=${encodeURIComponent(provider)}`;
}

/** The provider an address asks a key for, or null when it names none or not one. Pure. */
export function addKeyOf(search: string): string | null {
    const raw = new URLSearchParams(search).get(ADD_KEY_PARAM);
    return raw && SLUG.test(raw) ? raw : null;
}
