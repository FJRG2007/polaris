/**
 * What a permission and its area are called in the reader's language, for every
 * screen that lists the instance's permissions (the roles editor, one person's
 * capabilities).
 */

import { aliasedAppId } from "@/lib/app-aliases";
import { knownPermissions, permissionMeta, type Permission } from "@polaris/core";
import type { NamespaceTranslator } from "@/lib/i18n/types";

type Translate = NamespaceTranslator<"admin">;

/** An area's name in the reader's language. Keyed by the English name made
 *  camelCase ("Game servers" -> "gameServers"); an area added to the core list
 *  before the catalog knows it keeps its English name rather than a key. */
export function areaLabel(t: Translate, area: string): string {
    const key = `roles.areas.${area.toLowerCase().replace(/\s+(\w)/g, (_, next: string) => next.toUpperCase())}`;
    return t.has(key) ? t(key) : area;
}

/** A permission's name in the reader's language, falling back to the core's
 *  English for one the catalog does not know yet. */
export function permissionLabel(t: Translate, permission: Permission): string {
    const key = `roles.permissions.${permission}`;
    return t.has(key) ? t(key) : permissionMeta(permission).label;
}

/**
 * The app each built-in area belongs to, by the id the app switcher draws it
 * under, so a permission list shows the logo people already know the app by.
 * `null` is an area with no logo of its own (Inbox is part of Management, not
 * an app; Family has no app yet). An optional app's area is not listed: it is
 * the app that owns the area's permissions (`areaApp`), so a new app never adds
 * a line here (docs/building-apps.md). One app is one area: two areas drawn
 * with the same logo read as the same app listed twice.
 */
export const AREA_APPS: Readonly<Record<string, string | null>> = {
    Drive: "drive",
    Vault: "vault",
    Notes: "notes",
    Office: "office",
    VPN: "vpn",
    Mail: "mail",
    Automations: "automations",
    Chat: "chat",
    Polar: "polar",
    // Polaris Terminal is a native app, not one in the switcher.
    Terminal: null,
    Apps: "apps",
    Tools: "tools",
    Tasks: "tasks",
    Inbox: null,
    Family: null,
    Management: "admin"
};

/** The app id whose logo stands beside an area, or null for none. */
export function areaApp(area: string): string | null {
    if (Object.hasOwn(AREA_APPS, area)) return AREA_APPS[area]!;
    // An app's own area: the app its permissions belong to, built in or registered from its manifest.
    const owner = knownPermissions()
        .map((permission) => permissionMeta(permission))
        .find((meta) => meta.area === area && meta.app)?.app;
    return owner ? aliasedAppId(owner) : null;
}
