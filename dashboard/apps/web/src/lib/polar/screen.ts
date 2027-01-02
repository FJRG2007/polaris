/**
 * Where the person is when they ask Polar something: the app, the section of
 * its rail, and the record the address opens. A pointer, never the content -
 * thirty to eighty tokens a question, and `read_current_view` reads the record
 * itself, with the person's own access, only when the model needs it.
 *
 * The app and section come from the navigation (`APP_SECTIONS`), so a screen
 * added to a rail is described the day it lands. The record comes from the
 * address, through the table below: every screen with an id in its route says
 * what kind of thing that id is, and a test fails for a route that does not.
 * A screen that knows the record's name (or a selection) adds it with
 * `usePolarContext`.
 *
 * Client-safe.
 */

import { APP_SECTIONS } from "@/lib/apps";
import {
    appIntegrations,
    compileRoute,
    type AppIntegrationsView
} from "@/lib/apps/app-integrations";

/** One screen whose address names a record: the route as the file tree spells
 *  it, the kind of record, and the segment that holds its id. A null kind is a
 *  screen whose dynamic part is a view or a tab, not a record. */
export interface ScreenRecord {
    readonly route: string;
    readonly kind: string | null;
    readonly id?: string;
}

/**
 * Every dynamic screen of core, signed-in side. Ordered most specific first,
 * since the first match wins. An installed app's screens are its own to
 * describe (`polaris.integrations.screenKinds`), tried before these: they are
 * only ever under the paths its bundle serves.
 */
export const SCREEN_RECORDS: readonly ScreenRecord[] = [
    { route: "/o/[slug]", kind: "organization profile", id: "slug" },
    { route: "/u/[username]", kind: "user profile", id: "username" },
    {
        route: "/account/plugins/[pluginId]/settings/[group]",
        kind: "device plugin",
        id: "pluginId"
    },
    { route: "/account/plugins/[pluginId]/profiles", kind: "device plugin", id: "pluginId" },
    { route: "/account/plugins/[pluginId]/actions", kind: "device plugin", id: "pluginId" },
    { route: "/account/plugins/[pluginId]/transfer", kind: "device plugin", id: "pluginId" },
    { route: "/account/plugins/[pluginId]/official", kind: "device plugin", id: "pluginId" },
    { route: "/account/plugins/[pluginId]/details", kind: "device plugin", id: "pluginId" },
    { route: "/account/plugins/[pluginId]", kind: "device plugin", id: "pluginId" },
    { route: "/account/addons/[pluginId]", kind: "device plugin", id: "pluginId" },
    { route: "/account/app/[category]", kind: null },
    { route: "/account/api-keys/apps/[appId]", kind: "polar app", id: "appId" },
    { route: "/account/api-keys/[keyId]/usage", kind: "api key", id: "keyId" },
    { route: "/account/api-keys/[keyId]", kind: "api key", id: "keyId" },
    { route: "/account/assistants/[id]", kind: "connection", id: "id" },
    { route: "/account/organizations/[slug]/[[...section]]", kind: "organization", id: "slug" },
    { route: "/admin/apps/[appId]/settings/[screen]", kind: "marketplace app", id: "appId" },
    { route: "/admin/apps/[appId]/settings", kind: "marketplace app", id: "appId" },
    { route: "/admin/apps/[appId]", kind: "marketplace app", id: "appId" },
    { route: "/analytics/shared/[id]", kind: "analytics site", id: "id" },
    { route: "/analytics/visitors/[visitorId]", kind: "analytics visitor", id: "visitorId" },
    { route: "/admin/users/[id]/access", kind: "user", id: "id" },
    { route: "/admin/users/[id]/danger", kind: "user", id: "id" },
    { route: "/admin/users/[id]/security", kind: "user", id: "id" },
    { route: "/admin/users/[id]/sessions", kind: "user", id: "id" },
    { route: "/admin/users/[id]", kind: "user", id: "id" },
    { route: "/announcements/[id]", kind: "announcement", id: "id" },
    {
        route: "/polar/code-review/orchestration/compare/[groupId]",
        kind: "agent comparison",
        id: "groupId"
    },
    {
        route: "/polar/code-review/repositories/[repoId]/[section]",
        kind: "code review repository",
        id: "repoId"
    },
    {
        route: "/polar/code-review/repositories/[repoId]",
        kind: "code review repository",
        id: "repoId"
    },
    { route: "/polar/code-review/security/[findingId]", kind: "security finding", id: "findingId" },
    { route: "/apps/backups/[resourceId]", kind: "backup resource", id: "resourceId" },
    { route: "/apps/code/[owner]/[repo]/[number]", kind: "pull request", id: "number" },
    { route: "/apps/containers/[containerId]", kind: "container", id: "containerId" },
    { route: "/firewall/sites/[id]/[step]", kind: "protected site", id: "id" },
    { route: "/firewall/sites/[id]", kind: "protected site", id: "id" },
    { route: "/apps/deploy/[projectId]/[[...section]]", kind: "deploy project", id: "projectId" },
    { route: "/apps/installed/[id]/[[...tab]]", kind: "installed app", id: "id" },
    { route: "/game-servers/[id]/[[...tab]]", kind: "game server", id: "id" },
    { route: "/game-servers/[[...path]]", kind: null },
    { route: "/mail-server/[id]", kind: "mail server domain", id: "id" },
    { route: "/apps/marketplace/[appId]", kind: "marketplace app", id: "appId" },
    { route: "/apps/runners/repos/[owner]/[repo]/runs/[runId]", kind: "workflow run", id: "runId" },
    { route: "/apps/runners/repos/[owner]/[repo]", kind: "repository", id: "repo" },
    { route: "/apps/runners/repos/[owner]", kind: "repository owner", id: "owner" },
    { route: "/apps/servers/ups/[upsId]", kind: "ups", id: "upsId" },
    { route: "/apps/servers/[serverId]", kind: "server", id: "serverId" },
    // A device's one-time registration id, never a record to pass along.
    { route: "/vpn/register/[authId]", kind: null },
    { route: "/router/networks/[id]", kind: "router network", id: "id" },
    { route: "/router/networks/[id]/guests", kind: "router network", id: "id" },
    { route: "/router/equipment/[id]", kind: "router equipment", id: "id" },
    { route: "/router/equipment/[id]/internet", kind: "router equipment", id: "id" },
    { route: "/router/equipment/[id]/networks", kind: "router equipment", id: "id" },
    { route: "/router/equipment/[id]/dns", kind: "router equipment", id: "id" },
    { route: "/router/equipment/[id]/system", kind: "router equipment", id: "id" },
    { route: "/router/equipment/[id]/connections", kind: "router equipment", id: "id" },
    { route: "/automations/runs/[runId]", kind: "automation run", id: "runId" },
    { route: "/automations/[id]", kind: "automation", id: "id" },
    { route: "/chat/c/[channelId]/settings/[[...section]]", kind: "chat channel", id: "channelId" },
    { route: "/chat/c/[channelId]/[messageId]", kind: "chat message", id: "messageId" },
    { route: "/chat/c/[channelId]/[[...section]]", kind: "chat channel", id: "channelId" },
    { route: "/chat/i/[code]", kind: null },
    { route: "/chat/meetings/[meetingId]", kind: "meeting", id: "meetingId" },
    { route: "/chat/play/[sessionId]", kind: "game lobby", id: "sessionId" },
    { route: "/chat/s/[spaceId]/[[...section]]", kind: "chat space", id: "spaceId" },
    { route: "/chat/with/[userId]", kind: "direct conversation", id: "userId" },
    { route: "/drive/drop-points/text/[id]", kind: "text request", id: "id" },
    { route: "/drive/drop-points/[id]", kind: "drop point", id: "id" },
    { route: "/drive/snippets/[id]", kind: "snippet", id: "id" },
    { route: "/drive/invite/[id]", kind: "drive invitation", id: "id" },
    { route: "/mail/a/[accountId]", kind: "mail account", id: "accountId" },
    { route: "/mail/shared/[accountId]", kind: "shared mailbox", id: "accountId" },
    { route: "/mail/f/[folderId]", kind: "mail folder", id: "folderId" },
    { route: "/mail/label/[labelId]", kind: "mail label", id: "labelId" },
    { route: "/mail/t/[threadId]", kind: "mail conversation", id: "threadId" },
    { route: "/mail/[view]", kind: null },
    { route: "/office/c/[id]", kind: "office canvas", id: "id" },
    { route: "/terminals/[id]", kind: "terminal", id: "id" },
    { route: "/office/d/[id]", kind: "office document", id: "id" },
    { route: "/office/g/[id]", kind: "office diagram", id: "id" },
    { route: "/office/kind/[kind]", kind: null },
    { route: "/office/p/[id]", kind: "office presentation", id: "id" },
    { route: "/office/s/[id]", kind: "office sheet", id: "id" },
    { route: "/polar/artifacts/[id]", kind: "polar code deliverable", id: "id" },
    { route: "/polar/reviews/[id]", kind: "polar review board", id: "id" },
    { route: "/polar/shared/[id]", kind: "shared polar chat", id: "id" },
    { route: "/tasks/l/[listId]", kind: "task list", id: "listId" },
    { route: "/tasks/s/[spaceId]", kind: "task space", id: "spaceId" },
    { route: "/tasks/t/[taskId]", kind: "task", id: "taskId" },
    { route: "/telemetry/[project]/[[...rest]]", kind: "telemetry project", id: "project" },
    { route: "/watch/[kind]/[id]", kind: "watched resource", id: "id" },
    // An app the published catalog delivered: its screens are its own, named by the app.
    { route: "/x/[appId]/[[...path]]", kind: null }
];

const CORE = SCREEN_RECORDS.map((entry) => ({ entry, ...compileRoute(entry.route, "exact") }));

/** The installed apps' screens, then core's, compiled once per registration. */
let compiled: { from: readonly AppIntegrationsView[]; list: typeof CORE } = {
    from: [],
    list: CORE
};

function screens(): typeof CORE {
    const views = appIntegrations();
    if (compiled.from !== views) {
        const own = views.flatMap((view) =>
            view.screenKinds.map((entry) => ({ entry, ...compileRoute(entry.route, "exact") }))
        );
        compiled = { from: views, list: [...own, ...CORE] };
    }
    return compiled.list;
}

/** The screen record a route matches, or null. Exported for the test. */
export function screenRecordFor(pathname: string): ScreenRecord | null {
    return screens().find(({ pattern }) => pattern.test(pathname))?.entry ?? null;
}

export interface ScreenDescriptor {
    app?: string;
    section?: string;
    record?: { kind: string; id: string; name?: string };
}

/** Every rail entry, longest address first, so `/drive/shared` beats `/drive`. */
const SECTIONS = Object.entries(APP_SECTIONS)
    .flatMap(([app, sections]) =>
        sections.map((section) => ({ app, label: section.label, href: section.href }))
    )
    .sort((a, b) => b.href.length - a.href.length);

/** The app, section and record an address shows. */
export function screenFor(pathname: string): ScreenDescriptor {
    const path = pathname.replace(/\/+$/, "") || "/";
    const section = SECTIONS.find(({ href }) => path === href || path.startsWith(`${href}/`));
    const app = section?.app ?? path.split("/").filter(Boolean)[0];
    const descriptor: ScreenDescriptor = {
        ...(app ? { app } : {}),
        ...(section ? { section: section.label } : {})
    };
    const found = screens().find(({ pattern }) => pattern.test(path));
    if (!found?.entry.kind || !found.entry.id) return descriptor;
    const match = found.pattern.exec(path);
    const raw = match?.[found.names.indexOf(found.entry.id) + 1];
    if (!raw) return descriptor;
    let id: string;
    try {
        id = decodeURIComponent(raw);
    } catch {
        return descriptor;
    }
    return { ...descriptor, record: { kind: found.entry.kind, id } };
}
