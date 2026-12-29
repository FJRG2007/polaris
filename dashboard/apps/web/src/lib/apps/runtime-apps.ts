/**
 * Registers the apps of the published catalog with the screens that list
 * apps: the catalog every screen reads (`findApp`, the marketplace) and the rail
 * (`POLARIS_APPS`). The same on the server and in the browser, so both agree.
 *
 * Client-safe: plain data in, no server import.
 */

import { setRuntimeApps } from "./catalog";
import { appSetChanged } from "./app-set-changes";
import { replaceAppNotificationChannels } from "./app-notification-channels";
import { appIcon, bundledApp, navEntry, navSections } from "./bundled-apps";
import { APP_CATEGORIES, APP_SECTIONS, POLARIS_APPS } from "@/lib/apps";
import type { RuntimeAppView } from "./runtime-catalog-schema";
import { APP_LAUNCHER_COMMANDS } from "@/lib/search/launcher-commands";
import {
    registerAppEvents,
    registerAppTemplates,
    registerAppTemplateLinks,
    retainAppTemplateLinks,
    retainAppTemplates,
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
    registerAppFeeds,
    retainAppFeeds,
    registerAppNodes,
    retainAppNodes,
    registerAppPermissions,
    registerAppRestrictions,
    retainAppRestrictions,
    registerAppPermissionMinors,
    retainAppPermissionMinors,
    retainAppEvents,
    retainAppNotificationKinds,
    retainAppSteps,
    retainAppPermissions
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
    const first = last === "";
    last = key;
    setRuntimeApps(
        views.map(
            ({
                nav: _nav,
                permissionDefs: _permissions,
                limitDefs: _limits,
                suspendable: _suspendable,
                events: _events,
                eventNamespaces: _namespaces,
                eventPermissions: _asked,
                automationTemplates: _templates,
                automationTemplateLinks: _links,
                notificationKinds: _kinds,
                notificationChannels: _channels,
                automationSteps: _steps,
                automationNodes: _nodes,
                feeds: _feeds,
                mcpTools: _tools,
                mcpSearch: _search,
                mcpResources: _resources,
                mcpPrompts: _prompts,
                launcherCommands: _launcher,
                provides: _provides,
                sections: _sections,
                chatCommands: _commands,
                iconName,
                ...view
            }) => ({ ...view, icon: appIcon(iconName) })
        )
    );
    // Its automation triggers: a withdrawn app's go with it, and a trigger naming one is refused with the reason.
    retainAppEvents(views.filter((view) => view.events).map((view) => view.id));
    for (const view of views) {
        if (view.events)
            registerAppEvents(view.id, view.events, view.name, {
                namespaces: view.eventNamespaces ?? [],
                permissions: view.eventPermissions ?? []
            });
    }
    // Its ready-made automations, in the gallery while it is installed and its event offered.
    retainAppTemplates(views.filter((view) => view.automationTemplates).map((view) => view.id));
    for (const view of views)
        if (view.automationTemplates) registerAppTemplates(view.id, view.automationTemplates);
    // Its templates built in its own screens, in the same gallery.
    retainAppTemplateLinks(
        views.filter((view) => view.automationTemplateLinks).map((view) => view.id)
    );
    for (const view of views)
        if (view.automationTemplateLinks)
            registerAppTemplateLinks(view.id, view.automationTemplateLinks);
    // Its automation steps, offered in the editor under the app and run through its bundle.
    // Its Chat slash commands: listed and checked before its bundle loads.
    retainAppChatCommands(views.filter((view) => view.chatCommands).map((view) => view.id));
    for (const view of views)
        if (view.chatCommands) registerAppChatCommands(view.id, view.name, view.chatCommands);
    // Its MCP tools: their shape and gate known before its bundle loads.
    retainAppMcpTools(views.filter((view) => view.mcpTools).map((view) => view.id));
    for (const view of views) if (view.mcpTools) registerAppMcpTools(view.id, view.mcpTools);
    // Its `polaris_search` providers: their gate known before its bundle loads.
    retainAppMcpSearch(views.filter((view) => view.mcpSearch).map((view) => view.id));
    for (const view of views) if (view.mcpSearch) registerAppMcpSearch(view.id, view.mcpSearch);
    // Its MCP resources and prompts: their address, words and gate known before its bundle loads.
    retainAppMcpResources(
        views.filter((view) => view.mcpResources || view.mcpPrompts).map((view) => view.id)
    );
    for (const view of views) {
        registerAppMcpResources(view.id, view.mcpResources ?? []);
        registerAppMcpPrompts(view.id, view.mcpPrompts ?? []);
    }
    // The data feeds each provides and consumes: a withdrawn app does neither.
    retainAppFeeds(views.filter((view) => view.feeds).map((view) => view.id));
    for (const view of views) if (view.feeds) registerAppFeeds(view.id, view.name, view.feeds);
    retainAppSteps(views.filter((view) => view.automationSteps).map((view) => view.id));
    for (const view of views)
        if (view.automationSteps) registerAppSteps(view.id, view.name, view.automationSteps);
    // How its extension's nodes read and look, on every screen while its manifest is listed.
    retainAppNodes(views.filter((view) => view.automationNodes).map((view) => view.id));
    for (const view of views)
        if (view.automationNodes) registerAppNodes(view.id, view.name, view.automationNodes);
    // The ways of delivery it adds, kept for the settings page to draw.
    replaceAppNotificationChannels(
        views.map((view) => ({ id: view.id, channels: view.notificationChannels ?? [] }))
    );
    // Its kinds of alert, under a group of its own named after it in Account > Notifications ("apps"
    // only when that group cannot be made); a withdrawn app's are refused like any undeclared one.
    retainAppNotificationKinds(
        views.filter((view) => view.notificationKinds).map((view) => view.id)
    );
    for (const view of views) {
        if (!view.notificationKinds) continue;
        registerAppNotificationKinds(
            view.id,
            view.name,
            view.notificationKinds.map((kind) => ({ ...kind, group: view.id })),
            {
                own: { namespaces: [], groups: [{ id: view.id, label: view.name }] }
            }
        );
    }
    // Each app's own permissions, filed under its name; a withdrawn app's go with it.
    retainAppPermissions(views.filter((view) => view.permissionDefs).map((view) => view.id));
    for (const view of views)
        if (view.permissionDefs) registerAppPermissions(view.id, view.name, view.permissionDefs);
    // What each caps and how an account is suspended from it.
    retainAppRestrictions(
        views.filter((view) => view.limitDefs || view.suspendable).map((view) => view.id)
    );
    for (const view of views)
        if (view.limitDefs || view.suspendable) registerAppRestrictions(view.id, view);
    // What a minor may hold of each, as its manifest says (BUG-0230); the floor otherwise.
    retainAppPermissionMinors(views.filter((view) => view.permissionDefs).map((view) => view.id));
    for (const view of views)
        if (view.permissionDefs) registerAppPermissionMinors(view.id, view.permissionDefs);
    // What its bundle may add to the surfaces that are still code; anything else it adds is dropped.
    retainAppProvides(views.filter((view) => view.provides).map((view) => view.id));
    for (const view of views) if (view.provides) registerAppProvides(view.id, view.provides);
    // Its launcher commands that take a value, offered where their page is.
    for (const id of Object.keys(APP_LAUNCHER_COMMANDS)) delete APP_LAUNCHER_COMMANDS[id];
    for (const view of views) {
        if (view.launcherCommands)
            APP_LAUNCHER_COMMANDS[view.id] = view.launcherCommands.map((command) => ({
                app: view.id,
                ...command
            }));
    }
    // Its screens: its rail, search and the launcher read them like any app's.
    // An app this image carries is drawn from the copy of its manifest the image
    // has (`bundled-apps.ts`), already in APP_SECTIONS and POLARIS_APPS; the
    // published catalog adds the apps it does not carry, never a core screen.
    for (const id of sectioned) delete APP_SECTIONS[id];
    sectioned.clear();
    for (const view of views) {
        if (!view.sections || bundledApp(view.id) || Object.hasOwn(APP_SECTIONS, view.id)) continue;
        APP_SECTIONS[view.id] = navSections(
            view.sections.map((section) => ({
                label: { "en-US": section.label },
                path: section.href,
                ...(section.icon ? { icon: section.icon } : {}),
                ...(section.group ? { group: section.group } : {}),
                ...(section.permission ? { permission: section.permission } : {}),
                ...(section.limitFeature ? { limitFeature: section.limitFeature } : {}),
                keywords: section.keywords.map((keyword) => ({ "en-US": keyword })),
                ...(section.hidden ? { hidden: true } : {})
            }))
        );
        sectioned.add(view.id);
    }
    for (let index = POLARIS_APPS.length - 1; index >= 0; index--) {
        if (railed.has(POLARIS_APPS[index]?.id ?? "")) POLARIS_APPS.splice(index, 1);
    }
    railed.clear();
    const listed = new Set(POLARIS_APPS.map((app) => app.id));
    for (const view of views) {
        if (!view.nav || bundledApp(view.id) || listed.has(view.id)) continue;
        // A published app's nav names no other id and follows nothing: it opens at its own address.
        const { entry } = navEntry(
            {
                id: view.id,
                name: view.name,
                href: view.opensAt ?? `/x/${view.id}`,
                icon: appIcon(view.iconName),
                nav: { category: view.nav.category, permission: view.nav.permission }
            },
            RAIL_CATEGORIES
        );
        POLARIS_APPS.push({ ...entry, description: view.summary });
        railed.add(view.id);
    }
    // A manifest that changed (an app updated, added or withdrawn): whoever keeps a copy re-reads it.
    if (!first) appSetChanged();
}
