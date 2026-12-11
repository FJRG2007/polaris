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

export function RuntimeAppsRegistrar({
    apps,
    integrations = []
}: {
    apps: readonly RuntimeAppView[];
    integrations?: readonly AppIntegrationsView[];
}) {
    registerRuntimeApps(apps);
    // Only in the browser: the server keeps the set its loaded bundles registered.
    if (typeof window !== "undefined") registerAppIntegrations(integrations);
    return null;
}
