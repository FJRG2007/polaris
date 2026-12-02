/**
 * The integrations of the apps loaded on this server (`lib/apps/app-integrations`),
 * read from each bundle's manifest: what the layout hands the browser, and what
 * the server itself registers whenever a bundle is loaded, swapped or unloaded.
 *
 * Server-only.
 */

import type { LoadedBundle } from "./loader";
import { appMayProvide } from "@polaris/core";
import { integrationsView, registerAppIntegrations, staticPrefix, type AppIntegrationsView } from "@/lib/apps/app-integrations";

/** Where every route a bundle serves starts: the paths that are its own. */
function prefixesOf(bundle: LoadedBundle): Set<string> {
    return new Set(
        bundle.manifest.routes.map((route) => staticPrefix(route.slice(route.indexOf(" ") + 1))).filter((prefix) => prefix.length > 1)
    );
}

/** Each loaded bundle's integrations in `locale`; a bundle that declares none adds nothing. */
export function integrationViewsOf(bundles: readonly LoadedBundle[], locale: string): AppIntegrationsView[] {
    const views: AppIntegrationsView[] = [];
    for (const bundle of bundles) {
        const searches = Boolean(bundle.server.extension.searchRecords) && appMayProvide(bundle.id, "searchRecords");
        if (bundle.manifest.integrations === undefined && !searches) continue;
        const view = integrationsView(bundle.id, bundle.manifest.integrations, prefixesOf(bundle), locale, searches);
        if (view) views.push(view);
    }
    return views.sort((left, right) => left.app.localeCompare(right.app));
}

/** Register the loaded bundles' integrations on this server, in English like the rest of core's data. */
export function syncIntegrations(bundles: readonly LoadedBundle[]): void {
    registerAppIntegrations(integrationViewsOf(bundles, "en-US"));
}
