/**
 * The `polaris_search` providers an installed app declares in its manifest,
 * as providers the search asks.
 *
 * Id, word and gate come from the manifest (`core.appMcpSearchDefinitions`),
 * so they are known before the app's bundle loads: the scope a caller needs is
 * the provider's permission, one of the app's own. The bundle's handler
 * (`AppExtension.mcpSearchHandlers`) only answers, and each hit is checked
 * against the hit shape, its next steps naming only the app's own tools, before
 * the search ranks it.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import type { McpScope } from "./scope-table";
import type { McpSearchProvider } from "./search";
import type { AppMcpSearchHandler } from "@/lib/app-extensions/types";

type Handlers = () => Promise<Readonly<Record<string, AppMcpSearchHandler>>>;

function manifestProvider(definition: core.RegisteredAppMcpSearch, handlers: Handlers): McpSearchProvider {
    return {
        id: definition.id,
        app: definition.app,
        category: "productivity",
        scope: definition.permission as McpScope,
        async search(query, caller, limit) {
            const handler = (await handlers())[definition.id];
            // Thrown rather than answered empty, so the search says which app it lacks.
            if (!handler) throw new Error(`${definition.id} has no handler in its app`);
            return core.parseAppMcpSearchHits(definition, await handler(query, { userId: caller.userId }, limit), limit);
        }
    };
}

/** The providers one installed app's manifest declares; none without its handlers. */
export function manifestMcpSearchProviders(app: string, handlers: Handlers | undefined): McpSearchProvider[] {
    if (!handlers) return [];
    return core
        .appMcpSearchDefinitions()
        .filter((definition) => definition.app === app)
        .map((definition) => manifestProvider(definition, handlers));
}
