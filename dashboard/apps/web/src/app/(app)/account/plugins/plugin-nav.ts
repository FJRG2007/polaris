/**
 * Which screens a device plugin's rail holds (`pluginSubapp` in lib/apps.ts),
 * read from its manifest and what the desktop app offers for it, so any plugin
 * gets its own rail from what it declares.
 */

import type { PluginNav } from "@/lib/apps";
import { pluginSettingSections, pluginText, type InstalledPlugin, type PluginManifest } from "@polaris/core/device-plugins";

/** The host actions that close the device's vendor software: it holds the device, or it runs beside Polaris' driver. */
export const VENDOR_ACTION_IDS: readonly string[] = ["useInPolaris", "closeVendorApp"];

/** What the desktop app this page runs in can do for a plugin's screens. */
export interface PluginHostOffers {
    readonly profiles: boolean;
    readonly actions: boolean;
    readonly official: boolean;
}

/** One installed plugin's screens. A plugin not installed has only General and Details. */
export function pluginNavOf(manifest: PluginManifest, installed: Pick<InstalledPlugin, "profiles" | "actions"> | null, offers: PluginHostOffers, locale: string): PluginNav {
    if (!installed) return { name: manifest.name, groups: [], profiles: false, actions: false, transfer: false, official: false };
    const groups = pluginSettingSections(manifest).flatMap(({ group }) => (group ? [{ key: group.key, label: pluginText(group.label, locale), look: group.look }] : []));
    return {
        name: manifest.name,
        groups,
        device: manifest.groups.some((group) => group.look !== "rows"),
        profiles: offers.profiles && Boolean(installed.profiles),
        actions: offers.actions && manifest.settings.some((setting) => setting.kind === "action"),
        transfer: manifest.settings.length > 0,
        // Only for a device that has vendor software to pair with: its settings to import, or its vendor program to close.
        official: offers.official && (Boolean(manifest.importSource) || installed.actions.some((action) => VENDOR_ACTION_IDS.includes(action.id)))
    };
}
