/**
 * The deployment setting that adds `X-Fallback-Detail` to the compatible
 * API's answers (`router/headers.ts`). Off unless an administrator turns it
 * on in Polar's admin settings; nothing to configure anywhere else.
 *
 * Server-only.
 */

import { getSetting } from "@/lib/setting-store";

export const FALLBACK_DETAIL_KEY = "polar.routing.fallbackDetail";

/** Whether the deployment adds `X-Fallback-Detail`. */
export async function fallbackDetailOn(): Promise<boolean> {
    return (await getSetting(FALLBACK_DETAIL_KEY).catch(() => null)) === "true";
}
