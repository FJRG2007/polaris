/**
 * What the AI assistants list and a connection's own page read of the
 * connected apps: each grant with what it could be given and which of those
 * it never asked for, the databases it may be pointed at, and what each
 * permission on screen opens to.
 *
 * Server-only. The actions cut what is posted the same way again; nothing
 * here is trusted on the way back.
 */

import "server-only";
import { getLocale } from "@/lib/i18n/request";
import { scopesAvailableTo } from "@polaris/auth";
import type { ConnectedAppRow } from "./connected-apps";
import { listConnectedApps } from "@/lib/mcp/oauth/grants";
import type { DatabaseOption } from "./database-reach-picker";
import { isMcpScope, type McpScope } from "@/lib/mcp/scope-table";
import { editableScopes, mcpScopes } from "@/lib/mcp/oauth/scopes";
import { scopeAbilities, type ScopeAbilities } from "@/lib/mcp/abilities";

/**
 * Every app this person connected. What each could be given is what MCP
 * offers now and the old scopes it still holds, cut to what this person
 * holds; the ones it did not ask for are marked.
 */
export async function connectedAppRows(userId: string, isAdmin: boolean): Promise<ConnectedAppRow[]> {
    const [apps, available, supported] = await Promise.all([
        listConnectedApps(userId),
        scopesAvailableTo(userId, isAdmin),
        mcpScopes()
    ]);
    return apps.map((app) => {
        const requestable = new Set(app.requestable);
        const offered = editableScopes(app.scopes, supported, available);
        const unrequested = offered.filter((scope) => !requestable.has(scope));
        return { ...app, offered, unrequested };
    });
}

/** The databases an app may be pointed at, read only when one of these apps
 *  could be given a database permission: the list reaches the connection store. */
export async function databasesFor(
    userId: string,
    rows: readonly ConnectedAppRow[]
): Promise<DatabaseOption[]> {
    if (!rows.some((app) => app.offered.some((scope) => scope.startsWith("databases.")))) return [];
    return databaseOptions(userId);
}

/** What every permission these apps hold or are offered opens to, in one read
 *  of the tool list. */
export async function abilitiesFor(rows: readonly ConnectedAppRow[]): Promise<ScopeAbilities> {
    const shown = new Set<McpScope>();
    for (const app of rows) {
        for (const scope of [...app.scopes, ...app.offered]) if (isMcpScope(scope)) shown.add(scope);
    }
    return shown.size > 0 ? scopeAbilities(await getLocale(), [...shown]) : {};
}

/** The databases this person can open, as the picker lists them: names and
 *  engines, never an address. Empty when the list cannot be read - the
 *  picker then has nothing to tick, and the server keeps what is held. */
async function databaseOptions(userId: string): Promise<DatabaseOption[]> {
    try {
        const { listOpenable } = await import("@/lib/data/connections");
        return (await listOpenable(userId)).map((entry) => ({
            id: entry.id,
            name: entry.name,
            engine: entry.engine,
            project: entry.origin === "managed" ? entry.where : null
        }));
    } catch (error) {
        console.error("assistants: the databases could not be listed", error);
        return [];
    }
}
