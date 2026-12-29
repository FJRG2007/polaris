/**
 * "Chrome on Windows": what a passkey is called by the browser that made it. Pure
 * and client-safe, so the guess the name field opens on and the name the server
 * stores read the same way.
 */

import { describeClient } from "@polaris/core";
import type { NamespaceTranslator } from "@/lib/i18n/types";

/** The browser and system, whichever of the two is known, or null for neither. */
export function passkeyDeviceLabel(
    t: NamespaceTranslator<"accountSecurity">,
    userAgent: string | null | undefined,
    brands?: string | null,
    platform?: string | null
): string | null {
    const { browser, os } = describeClient(userAgent, brands, platform);
    const knownBrowser = browser === "Unknown browser" ? null : browser;
    const knownOs = os === "Unknown OS" ? null : os;
    if (knownBrowser && knownOs)
        return t("passkeys.browserOn", { browser: knownBrowser, os: knownOs });
    return knownBrowser ?? knownOs;
}
