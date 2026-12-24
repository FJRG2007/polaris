/**
 * The automation packages this server knows, checked once against the
 * manifest schema when first read: a manifest that does not parse is logged
 * and left out, never half-loaded.
 *
 * The editor's picker searches it here, a page at a time, so the browser never
 * holds the whole catalog however many packages it grows to.
 */

import type { z } from "zod";
import * as core from "@polaris/core";
import { GITHUB } from "./builtins/github";
import { EMAIL_PACKAGE, POLARIS_PACKAGE } from "./builtins/polaris";
import { DISCORD_PACKAGE, SLACK_PACKAGE, TELEGRAM_PACKAGE } from "./builtins/messaging";

/** A manifest as written, before its defaults are filled in by the schema. */
export type PackageManifestInput = z.input<typeof core.packageManifestSchema>;

/**
 * Requests and incoming webhooks to and from any service. Its steps are the
 * engine's own HTTP request and webhook trigger, which the picker already
 * lists; the manifest files them under the package for the catalog.
 */
const HTTP_PACKAGE: PackageManifestInput = {
    id: "http",
    version: "1.0.0",
    name: "HTTP",
    description: "Call any web address, or start an automation when one calls Polaris.",
    icon: "globe",
    category: "http",
    auth: { kind: "none" },
    actions: [],
    triggers: [
        { id: "webhook", version: 1, label: "Webhook", node: "core.webhook" },
        { id: "alert", version: 1, label: "Alert received", node: "core.alertIn" }
    ]
};

export const BUILTIN_PACKAGES: readonly PackageManifestInput[] = [
    POLARIS_PACKAGE,
    HTTP_PACKAGE,
    GITHUB,
    SLACK_PACKAGE,
    DISCORD_PACKAGE,
    TELEGRAM_PACKAGE,
    EMAIL_PACKAGE
];

/** Every manifest that parses, by id; a second one with an id already taken is left out. */
export function loadPackages(manifests: readonly unknown[]): Map<string, core.PackageManifest> {
    const loaded = new Map<string, core.PackageManifest>();
    for (const manifest of manifests) {
        const parsed = core.packageManifestSchema.safeParse(manifest);
        if (!parsed.success) {
            const id = (manifest as { id?: unknown } | null)?.id;
            console.error(`polaris: automation package ${String(id)} is not valid:`, parsed.error.issues[0]);
            continue;
        }
        if (loaded.has(parsed.data.id)) continue;
        loaded.set(parsed.data.id, parsed.data);
    }
    return loaded;
}

let registry: Map<string, core.PackageManifest> | null = null;

function packages(): Map<string, core.PackageManifest> {
    return (registry ??= loadPackages(BUILTIN_PACKAGES));
}

export function packageManifest(id: string): core.PackageManifest | null {
    return packages().get(id) ?? null;
}

/** The exact action a saved step names, with its package; null when either is gone. */
export function pinnedPackageAction(
    pkg: string,
    action: string,
    version: number
): { manifest: core.PackageManifest; action: core.PackageAction } | null {
    const manifest = packageManifest(pkg);
    const found = manifest ? core.pinnedAction(manifest, action, version) : null;
    return manifest && found ? { manifest, action: found } : null;
}

export interface PackageActionPage {
    readonly items: core.PackageActionView[];
    readonly next: string | null;
}

const PAGE_MOST = 50;

/**
 * One page of the actions the picker offers - the newest version of each -
 * matching `query` in the package's or the action's name, in catalog order.
 * `ids` reads specific `<package>/<action>@<version>` entries back, deprecated
 * or not, so a saved step always finds its own.
 */
export function searchPackageActions(input: {
    readonly query?: string;
    readonly cursor?: string | null;
    readonly limit?: number;
    readonly ids?: readonly string[];
}): PackageActionPage {
    if (input.ids) {
        const items = input.ids.flatMap((ref) => {
            const parsed = core.parsePackageActionRef(ref);
            const found = parsed && pinnedPackageAction(parsed.package, parsed.action, parsed.version);
            return found ? [core.packageActionView(found.manifest, found.action)] : [];
        });
        return { items, next: null };
    }
    const terms = core.normalizeSearchText(input.query ?? "").split(/\s+/).filter(Boolean);
    const limit = Math.max(1, Math.min(input.limit ?? 25, PAGE_MOST));
    const start = Math.max(0, Number.parseInt(input.cursor ?? "0", 10) || 0);
    const matches: core.PackageActionView[] = [];
    for (const manifest of packages().values())
        for (const action of core.latestActions(manifest)) {
            const text = core.normalizeSearchText(`${manifest.name} ${action.label} ${action.description} ${manifest.id}`);
            if (terms.every((term) => text.includes(term))) matches.push(core.packageActionView(manifest, action));
        }
    const items = matches.slice(start, start + limit);
    return { items, next: start + limit < matches.length ? String(start + limit) : null };
}
