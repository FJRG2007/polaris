/**
 * Registers real app manifests (`dashboard/apps/<folder>/package.json`) the way
 * the image's bundle index delivers them, so a test reads an app's automation
 * events, nodes and words from the same source the dashboard does.
 */

import { join, resolve } from "node:path";
import { HOST_API } from "@polaris/app-host/version";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { PERMISSIONS } from "@polaris/core";
import { readAppCatalog, runtimeViews } from "@/lib/apps/runtime-catalog-schema";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

/** The permissions this dashboard knows, as `runtime-catalog.ts` reads them (without its server imports). */
const KNOWN_PERMISSIONS: ReadonlySet<string> = new Set(PERMISSIONS);
const APPS = resolve(__dirname, "../../..");
const ISSUED = "2026-12-02T00:00:00.000Z";
const bundle = { file: "app.zip", digest: `sha256:${"e".repeat(64)}`, size: 1024 };

/** An app's catalog entry as the image's bundle index carries it: its package.json manifest. */
export function manifestEntry(folder: string): Record<string, unknown> {
    const pkg = readAppPackage(join(APPS, folder, "package.json")) as {
        version: string;
        polaris: { id: string; catalog: Record<string, unknown> };
    };
    // A null says "nothing here" in the manifest; `catalogEntry` (scripts/app-catalog.mjs) leaves it out of the entry.
    const declared = Object.fromEntries(
        Object.entries(pkg.polaris.catalog).filter(([, value]) => value !== null)
    );
    return {
        id: pkg.polaris.id,
        version: pkg.version,
        hostApi: HOST_API,
        ...declared,
        bundle,
        published: ISSUED
    };
}

/** Register `entries` as the listed catalog, in `locale`; an empty list forgets every app. Throws on an entry the host drops. */
export function deliverApps(entries: readonly Record<string, unknown>[], locale = "en-US"): void {
    const catalog = readAppCatalog({ schema: 1, kind: "apps", issued: ISSUED, apps: entries });
    if ((catalog?.apps.length ?? 0) !== entries.length)
        throw new Error("a manifest entry did not read");
    registerRuntimeApps(
        runtimeViews(
            catalog,
            KNOWN_PERMISSIONS,
            locale,
            new Set(entries.map((entry) => String(entry.id)))
        )
    );
}

/** Register the real manifests of the app folders named, in `locale`. */
export function deliverManifests(folders: readonly string[], locale = "en-US"): void {
    deliverApps(folders.map(manifestEntry), locale);
}
