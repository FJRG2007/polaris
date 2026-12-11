/**
 * The tools this Polaris offers over MCP right now, and the scopes they use.
 *
 * Core's own tools are one reviewed list (`tools/index.ts`). The installable
 * apps add theirs through the extension registry, and only while they are
 * installed: an app that is not here has no tools on the list, a call to one is
 * a call to a tool that does not exist, and its scopes are not offered to
 * anybody. That is read on every request, not once, so installing or removing
 * an app changes what an assistant sees on its next call.
 *
 * An app's tool is held to what core's are: a name a model can address and no
 * other tool already has, and a scope from the table, because a tool with no
 * scope or a scope nobody can be granted would either be open to every
 * credential or to none. One that breaks either rule is left out and logged.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { MCP_SEARCH_PROVIDERS, MCP_TOOLS } from "./tools";
import type { McpSearchProvider } from "./search";
import type { McpServerFeatures } from "./resources";
import { toolScopes, type McpTool } from "./protocol";
import { isLegacyScope, isMcpScope, orderScopes, type McpScope } from "./scope-table";

const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** Every tool, core's first and then the installed apps', in that order. */
export async function mcpTools(): Promise<McpTool<never>[]> {
    // Loaded here rather than at the top: the registry reaches every installed
    // app's extension, which the core list has no need of.
    const { appMcpTools } = await import("@/lib/app-extensions/registry");
    const tools: McpTool<never>[] = [...MCP_TOOLS];
    const taken = new Set(tools.map((tool) => tool.name));
    for (const { app, tool } of await appMcpTools()) {
        const scopes = toolScopes(tool);
        const problem = !TOOL_NAME.test(tool.name)
            ? "a name a model cannot address"
            : taken.has(tool.name)
              ? "a name another tool already has"
              : scopes.length === 0 || !scopes.every(isMcpScope)
                ? "no scope from the table"
                : null;
        if (problem) {
            console.error(`polaris: ${app}'s MCP tool ${tool.name} has ${problem}; left out.`);
            continue;
        }
        taken.add(tool.name);
        tools.push(tool);
    }
    return tools;
}

/**
 * The resources and prompts this server offers besides its tools: the
 * installed apps' declared ones, each behind a scope from the table. One whose
 * scope is not offered is left out, as a tool would be.
 */
export async function mcpServerFeatures(): Promise<McpServerFeatures> {
    const { appMcpServerFeatures } = await import("@/lib/app-extensions/registry");
    const features = await appMcpServerFeatures().catch((caught: unknown) => {
        console.error("polaris: the apps' MCP resources and prompts could not be listed:", caught);
        return { resources: [], prompts: [] } satisfies McpServerFeatures;
    });
    return {
        resources: features.resources.filter((resource) => isMcpScope(resource.scope)),
        prompts: features.prompts.filter((prompt) => isMcpScope(prompt.scope))
    };
}

/**
 * Every search provider `polaris_search` asks: core's, then the installed
 * apps'. Held to the rules a tool is - a unique id and a scope from the table
 * - and one that breaks either is left out and logged.
 */
export async function mcpSearchProviders(): Promise<McpSearchProvider[]> {
    const { appMcpSearchProviders } = await import("@/lib/app-extensions/registry");
    const providers: McpSearchProvider[] = [...MCP_SEARCH_PROVIDERS];
    const taken = new Set(providers.map((provider) => provider.id));
    for (const { app, provider } of await appMcpSearchProviders()) {
        const scopes = toolScopes(provider);
        const problem = taken.has(provider.id)
            ? "an id another provider already has"
            : scopes.length === 0 || !scopes.every(isMcpScope)
              ? "no scope from the table"
              : null;
        if (problem) {
            console.error(
                `polaris: ${app}'s search provider ${provider.id} has ${problem}; left out.`
            );
            continue;
        }
        taken.add(provider.id);
        providers.push(provider);
    }
    return providers;
}

/**
 * The scopes a credential can be granted now: every one some available tool
 * asks for, in the table's order. A scope kept only for older grants is not
 * among them - the grants that hold it keep it, and nobody is offered it anew.
 */
export function scopesOf(tools: readonly McpTool<never>[]): McpScope[] {
    const used = new Set<McpScope>();
    for (const tool of tools) {
        for (const scope of toolScopes(tool)) if (!isLegacyScope(scope) && !core.isLegacyPermission(scope)) used.add(scope);
    }
    return orderScopes(used);
}
