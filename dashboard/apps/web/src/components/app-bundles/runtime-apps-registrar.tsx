"use client";

/**
 * Hands the browser the apps of the published catalog before the screens
 * under it render, so a store card, the rail and `findApp` know an app this
 * image was built without, and how each installed app plugs into the shared
 * surfaces (`lib/apps/app-integrations`). Renders nothing.
 */

import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import type { RuntimeAppView } from "@/lib/apps/runtime-catalog-schema";
import { registerAppIntegrations, type AppIntegrationsView } from "@/lib/apps/app-integrations";
import { appSetChanged } from "@/lib/apps/app-set-changes";
import { useLayoutEffect } from "react";

/**
 * The server never registers here. Its catalog is one for the whole process
 * (`lib/apps/runtime-catalog.ts`, in English), read by everything it does for
 * anybody - the automation steps it offers, the permission and notification
 * groups it names. Registering a viewer's words into it from a render named
 * every app in the language of whoever last loaded a page (BUG-0495).
 *
 * The browser registers the same English set while it hydrates, so its first
 * render is the server's, then puts in the viewer's own words before paint.
 */
export function RuntimeAppsRegistrar({
    apps,
    localized,
    integrations = []
}: {
    /** The catalog in English, as the server holds it. */
    apps: readonly RuntimeAppView[];
    /** The same catalog in the viewer's language; absent when that is English. */
    localized?: readonly RuntimeAppView[];
    integrations?: readonly AppIntegrationsView[];
}) {
    const browser = typeof window !== "undefined";
    if (browser) {
        registerRuntimeApps(apps);
        registerAppIntegrations(integrations);
    }
    useLayoutEffect(() => {
        if (!localized) return;
        registerRuntimeApps(localized);
        appSetChanged();
    }, [localized]);
    return null;
}
