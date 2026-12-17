/**
 * Registers every app package's `polaris.integrations` the way a server that
 * loaded all of their bundles does: the block as the bundler copies it, its
 * routes checked against the routes the package serves. No app is named here,
 * so a package added under dashboard/apps/ is picked up as it is.
 */

import { join, relative, sep } from "node:path";
import { existsSync, readdirSync, statSync } from "node:fs";
import {
    integrationsView,
    registerAppIntegrations,
    staticPrefix,
    type AppIntegrationsView
} from "@/lib/apps/app-integrations";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

export const APPS_DIR = join(__dirname, "..", "..", "..");

export interface AppPackage {
    readonly dir: string;
    readonly id: string;
    readonly integrations: unknown;
}

/** Every app package with a `polaris` section. */
export function appPackages(): AppPackage[] {
    return readdirSync(APPS_DIR)
        .map((name) => join(APPS_DIR, name))
        .flatMap((dir) => {
            const file = join(dir, "package.json");
            if (!existsSync(file)) return [];
            const polaris = (
                readAppPackage(file) as { polaris?: { id?: string; integrations?: unknown } }
            ).polaris;
            return polaris?.id ? [{ dir, id: polaris.id, integrations: polaris.integrations }] : [];
        });
}

/** Every route a package serves (page.tsx and route.ts under src/routes), as the file tree spells it. */
export function routesOf(dir: string, file?: "page.tsx" | "route.ts"): string[] {
    const root = join(dir, "src", "routes");
    if (!existsSync(root)) return [];
    const found: string[] = [];
    const walk = (at: string) => {
        for (const name of readdirSync(at)) {
            const path = join(at, name);
            if (statSync(path).isDirectory()) walk(path);
            else if (file ? name === file : name === "page.tsx" || name === "route.ts")
                found.push(`/${relative(root, at).split(sep).join("/")}`);
        }
    };
    walk(root);
    return found;
}

/** Each package's integrations in `locale`. */
export function packageIntegrationViews(
    locale = "en-US",
    searchesRecords: ReadonlySet<string> = new Set()
): AppIntegrationsView[] {
    return appPackages().flatMap((app) => {
        const prefixes = new Set(
            routesOf(app.dir)
                .map(staticPrefix)
                .filter((prefix) => prefix.length > 1)
        );
        const view = integrationsView(
            app.id,
            app.integrations,
            prefixes,
            locale,
            searchesRecords.has(app.id)
        );
        return view && (app.integrations !== undefined || searchesRecords.has(app.id))
            ? [view]
            : [];
    });
}

/** Register every package's integrations, as if every app were installed. */
export function registerPackageIntegrations(
    locale = "en-US",
    searchesRecords: ReadonlySet<string> = new Set()
): void {
    registerAppIntegrations(packageIntegrationViews(locale, searchesRecords));
}
