/**
 * The permissions of the apps this repository builds into the image, registered
 * from each app's own manifest (`polaris.catalog.permissionDefs`) the way a
 * running dashboard registers them from its bundle index at boot. Core lists
 * none of them, so a test of an app's own checks needs its app registered first.
 */

import { join } from "node:path";
import { readdirSync } from "node:fs";
import { registerAppPermissions } from "@polaris/core";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

const APPS = join(__dirname, "../../..");

for (const name of readdirSync(APPS)) {
    let app: {
        id?: string;
        catalog?: {
            name?: Record<string, string>;
            permissionDefs?: {
                key: string;
                label: Record<string, string>;
                hint?: Record<string, string>;
                implies?: string[];
                writes?: boolean;
            }[];
        };
    };
    try {
        app = readAppPackage(join(APPS, name, "package.json")).polaris ?? {};
    } catch {
        continue;
    }
    const defs = app.catalog?.permissionDefs;
    if (!app.id || !defs?.length) continue;
    registerAppPermissions(
        app.id,
        app.catalog?.name?.["en-US"] ?? app.id,
        defs.map((definition) => ({
            key: definition.key,
            label: definition.label["en-US"] ?? definition.key,
            ...(definition.hint?.["en-US"] ? { hint: definition.hint["en-US"] } : {}),
            implies: definition.implies ?? [],
            writes: definition.writes ?? false
        }))
    );
}
