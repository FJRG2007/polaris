/**
 * Registers the apps of the published catalog with the screens that list
 * apps: the catalog every screen reads (`findApp`, the marketplace) and the rail
 * (`POLARIS_APPS`). The same on the server and in the browser, so both agree.
 *
 * Client-safe: plain data in, no server import.
 */

import { Package } from "lucide-react";
import { setRuntimeApps } from "./catalog";
import { APP_CATEGORIES, APP_SECTIONS, POLARIS_APPS, type AppEntry, type AppSection } from "@/lib/apps";
import type { RuntimeAppView } from "./runtime-catalog-schema";
import { APP_LAUNCHER_COMMANDS } from "@/lib/search/launcher-commands";
import {
    registerAppEvents,
    registerAppMcpTools,
    retainAppMcpTools,
    registerAppMcpSearch,
    retainAppMcpSearch,
    registerAppMcpResources,
    registerAppMcpPrompts,
    retainAppMcpResources,
    registerAppProvides,
    retainAppProvides,
    registerAppChatCommands,
    retainAppChatCommands,
    registerAppNotificationKinds,
    registerAppSteps,
    registerAppPermissions,
    registerAppPermissionMinors,
    retainAppPermissionMinors,
    retainAppEvents,
    retainAppNotificationKinds,
    retainAppSteps,
    retainAppPermissions,
    type Permission
} from "@polaris/core";

const RAIL_CATEGORIES: ReadonlySet<string> = new Set(APP_CATEGORIES.map((category) => category.id));

/** Ids this module put on the rail, so a later registration replaces them rather than adding twice. */
const railed = new Set<string>();
/** Ids whose screens this module filed, so a later registration replaces them. */
const sectioned = new Set<string>();

let last = "";

/** Register `views`; a repeat of the same list does nothing. */
export function registerRuntimeApps(views: readonly RuntimeAppView[]): void {
    const key = JSON.stringify(views);
    if (key === last) return;
    last = key;
    setRuntimeApps(views.map(({ nav: _nav, permissionDefs: _permissions, events: _events, notificationKinds: _kinds, automationSteps: _steps, mcpTools: _tools, mcpSearch: _search, mcpResources: _resources, mcpPrompts: _prompts, launcherCommands: _launcher, provides: _provides, sections: _sections, chatCommands: _commands, ...view }) => ({ ...view, icon: Package })));
    // Its automation triggers: a withdrawn app's go with it, and a trigger naming one is refused with the reason.
    retainAppEvents(views.filter((view) => view.events).map((view) => view.id));
    for (const view of views) if (view.events) registerAppEvents(view.id, view.events, view.name);
    // Its automation steps, offered in the editor under the app and run through its bundle.
    // Its Chat slash commands: listed and checked before its bundle loads.
    retainAppChatCommands(views.filter((view) => view.chatCommands).map((view) => view.id));
    for (const view of views) if (view.chatCommands) registerAppChatCommands(view.id, view.name, view.chatCommands);
    // Its MCP tools: their shape and gate known before its bundle loads.
    retainAppMcpTools(views.filter((view) => view.mcpTools).map((view) => view.id));
    for (const view of views) if (view.mcpTools) registerAppMcpTools(view.id, view.mcpTools);
    // Its `polaris_search` providers: their gate known before its bundle loads.
    retainAppMcpSearch(views.filter((view) => view.mcpSearch).map((view) => view.id));
    for (const view of views) if (view.mcpSearch) registerAppMcpSearch(view.id, view.mcpSearch);
    // Its MCP resources and prompts: their address, words and gate known before its bundle loads.
    retainAppMcpResources(views.filter((view) => view.mcpResources || view.mcpPrompts).map((view) => view.id));
    for (const view of views) {
        registerAppMcpResources(view.id, view.mcpResources ?? []);
        registerAppMcpPrompts(view.id, view.mcpPrompts ?? []);
    }
    retainAppSteps(views.filter((view) => view.automationSteps).map((view) => view.id));
    for (const view of views) if (view.automationSteps) registerAppSteps(view.id, view.name, view.automationSteps);
    // Its kinds of alert, under "apps" in Account > Notifications; a withdrawn app's are refused like any undeclared one.
    retainAppNotificationKinds(views.filter((view) => view.notificationKinds).map((view) => view.id));
    for (const view of views) if (view.notificationKinds) registerAppNotificationKinds(view.id, view.name, view.notificationKinds);
    // Each app's own permissions, filed under its name; a withdrawn app's go with it.
    retainAppPermissions(views.filter((view) => view.permissionDefs).map((view) => view.id));
    for (const view of views) if (view.permissionDefs) registerAppPermissions(view.id, view.name, view.permissionDefs);
    // What a minor may hold of each, as its manifest says (BUG-0230); the floor otherwise.
    retainAppPermissionMinors(views.filter((view) => view.permissionDefs).map((view) => view.id));
    for (const view of views) if (view.permissionDefs) registerAppPermissionMinors(view.id, view.permissionDefs);
    // What its bundle may add to the surfaces that are still code; anything else it adds is dropped.
    retainAppProvides(views.filter((view) => view.provides).map((view) => view.id));
    for (const view of views) if (view.provides) registerAppProvides(view.id, view.provides);
    // Its launcher commands that take a value, offered where their page is.
    for (const id of Object.keys(APP_LAUNCHER_COMMANDS)) delete APP_LAUNCHER_COMMANDS[id];
    for (const view of views) {
        if (view.launcherCommands) APP_LAUNCHER_COMMANDS[view.id] = view.launcherCommands.map((command) => ({ app: view.id, ...command }));
    }
    // Its screens: its rail, search and the launcher read them like any app's.
    for (const id of sectioned) delete APP_SECTIONS[id];
    sectioned.clear();
    for (const view of views) {
        if (!view.sections || Object.hasOwn(APP_SECTIONS, view.id)) continue;
        APP_SECTIONS[view.id] = view.sections.map(
            (section): AppSection => ({
                label: section.label,
                href: section.href,
                icon: Package,
                keywords: [...section.keywords],
                ...(section.hidden ? { hidden: true } : {}),
                ...(section.permission ? { needs: section.permission as Permission } : {})
            })
        );
        sectioned.add(view.id);
    }
    for (let index = POLARIS_APPS.length - 1; index >= 0; index--) {
        if (railed.has(POLARIS_APPS[index]?.id ?? "")) POLARIS_APPS.splice(index, 1);
    }
    railed.clear();
    const baked = new Set(POLARIS_APPS.map((app) => app.id));
    for (const view of views) {
        if (!view.nav || baked.has(view.id)) continue;
        const entry: AppEntry = {
            id: view.id,
            label: view.name,
            description: view.summary,
            icon: Package,
            href: view.opensAt ?? `/x/${view.id}`,
            category: (RAIL_CATEGORIES.has(view.nav.category) ? view.nav.category : "work") as AppEntry["category"],
            // Checked against this dashboard's permissions by `appEntryFit` before a nav is handed over.
            permission: view.nav.permission as Permission,
            requiresApp: view.id
        };
        POLARIS_APPS.push(entry);
        railed.add(view.id);
    }
}
