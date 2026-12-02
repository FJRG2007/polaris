/**
 * An MCP connection's scopes filed under the same areas an API key's
 * permissions are (`SCOPE_GROUPS`), so a connected assistant's page reads like
 * a key's: Tasks under Tasks, Notes under Notes, not one "Productivity" heading
 * over a dozen apps.
 *
 * A finer scope sits in the area of the permission it stands on (`mail.send`
 * under Mail, `places.control` under Home), except the database scopes: they
 * stand on reading deployments but reach databases outside Polaris, and are
 * their own area. An installed app's own permission is filed under that app,
 * and anything no area lists under "Other", so a scope on offer is never left
 * off the page.
 *
 * Titles are English, as `SCOPE_GROUPS` writes them; the page puts them in the
 * reader's words. Client-safe and pure.
 */

import type { ScopeLevels } from "@/lib/scope-levels";
import { SCOPE_GROUPS, scopeAppArea } from "@/lib/api-key-scopes";
import { scopeRequires, type McpScope } from "@/lib/mcp/scope-table";

export interface McpScopeArea {
    readonly title: string;
    readonly scopes: McpScope[];
    readonly app?: string;
    readonly levels?: ScopeLevels<McpScope>;
}

/** The area the database scopes are filed under. */
// i18n-ignore said in the reader's words by account/assistants/connection-form
const DATABASES = "Databases";

/** Where the area of the database scopes goes: after Deployments. */
const DATABASES_AFTER = "Deployments";

/**
 * None / read / read and write over the finer scopes, for the areas whose MCP
 * scopes are not the permissions `SCOPE_GROUPS` gives levels to. A scope in
 * neither level (a camera's picture) keeps a box of its own.
 */
const MCP_LEVELS: Readonly<Record<string, ScopeLevels<McpScope>>> = {
    Mail: { read: ["mail.read"], write: ["mail.read", "mail.send"] },
    Calendar: { read: ["calendar.read"], write: ["calendar.read", "calendar.manage"] },
    Home: {
        read: ["places.read"],
        write: ["places.read", "places.control", "places.routines"]
    },
    "Game servers": {
        read: ["gameservers.read"],
        write: ["gameservers.read", "gameservers.moderate", "gameservers.manage"]
    },
    [DATABASES]: { read: ["databases.read"], write: ["databases.read", "databases.write"] }
};

/** The areas that have levels of their own here, for the test that holds optional apps' to a list. */
export const MCP_LEVEL_AREAS: readonly string[] = Object.keys(MCP_LEVELS);

/** The scopes, in the order given, in their areas; `other` is the title of
 *  the area for what none lists. Empty areas are left out. */
export function mcpScopeAreas(scopes: readonly McpScope[], other: string): McpScopeArea[] {
    const areas: McpScopeArea[] = [];
    for (const group of SCOPE_GROUPS) {
        const members = new Set<string>(group.scopes);
        areas.push({
            title: group.title,
            scopes: scopes.filter(
                (scope) => !scope.startsWith("databases.") && members.has(scopeRequires(scope))
            ),
            app: group.app,
            levels: MCP_LEVELS[group.title] ?? (group.levels as ScopeLevels<McpScope> | undefined)
        });
        if (group.title === DATABASES_AFTER) {
            areas.push({
                title: DATABASES,
                scopes: scopes.filter((scope) => scope.startsWith("databases.")),
                levels: MCP_LEVELS[DATABASES]
            });
        }
    }
    const listed = new Set<string>(areas.flatMap((area) => area.scopes));
    const apps = new Map<string, McpScopeArea>();
    for (const scope of scopes) {
        const area = listed.has(scope) ? null : scopeAppArea(scopeRequires(scope));
        if (!area) continue;
        const entry = apps.get(area.app) ?? { title: area.title, scopes: [], app: area.app };
        entry.scopes.push(scope);
        apps.set(area.app, entry);
        listed.add(scope);
    }
    const rest = scopes.filter((scope) => !listed.has(scope));
    return [
        ...areas.filter((area) => area.scopes.length > 0),
        ...apps.values(),
        ...(rest.length > 0 ? [{ title: other, scopes: rest }] : [])
    ];
}
