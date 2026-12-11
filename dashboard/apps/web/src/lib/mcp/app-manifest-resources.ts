/**
 * The MCP resources and prompts installed apps declare in their manifests, as
 * this server offers them (`lib/mcp/resources.ts`).
 *
 * Address, words, type and gate come from the manifest
 * (`core.appMcpResourceDefinitions`, `core.appMcpPromptDefinitions`), so they
 * are known before an app's bundle loads; the scope a caller needs is the
 * declared permission, one of the app's own. A resource's text comes from the
 * bundle (`AppExtension.mcpResourceHandlers`) and is checked against its
 * declared type; a prompt is the manifest's words with the arguments put in,
 * and runs no app code at all.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { McpRefusal } from "./protocol";
import type { McpScope } from "./scope-table";
import type { McpPrompt, McpResource } from "./resources";
import type { AppMcpResourceHandler } from "@/lib/app-extensions/types";

type Handlers = () => Promise<Readonly<Record<string, AppMcpResourceHandler>>>;

function manifestResource(resource: core.RegisteredAppMcpResource, handlers: Handlers): McpResource {
    return {
        uri: resource.uri,
        name: resource.name,
        title: resource.title,
        description: resource.description,
        mimeType: resource.mimeType,
        scope: resource.permission as McpScope,
        match: (uri) => core.matchAppMcpResource(resource, uri),
        async read(values, caller) {
            const handler = (await handlers().catch(() => ({}) as Record<string, AppMcpResourceHandler>))[resource.name];
            if (!handler) throw new McpRefusal(`${resource.name} is not available right now: its app did not load.`);
            const answer = await handler(values, { userId: caller.userId });
            if (answer.refused) throw new McpRefusal(answer.refused.slice(0, 300));
            if (resource.mimeType === "application/json") {
                if (answer.data === undefined) throw new Error(`${resource.name} answered no data`);
                return JSON.stringify(answer.data);
            }
            if (typeof answer.text !== "string") throw new Error(`${resource.name} answered no text`);
            return answer.text;
        }
    };
}

function manifestPrompt(prompt: core.RegisteredAppMcpPrompt): McpPrompt {
    return {
        name: prompt.name,
        title: prompt.title,
        description: prompt.description,
        arguments: prompt.arguments,
        scope: prompt.permission as McpScope,
        get: async (args) => core.renderAppMcpPrompt(prompt, args)
    };
}

/** The resources one installed app's manifest declares; none without its handlers. */
export function manifestMcpResources(app: string, handlers: Handlers | undefined): McpResource[] {
    if (!handlers) return [];
    return core
        .appMcpResourceDefinitions()
        .filter((resource) => resource.app === app)
        .map((resource) => manifestResource(resource, handlers));
}

/** The prompts one installed app's manifest declares. */
export function manifestMcpPrompts(app: string): McpPrompt[] {
    return core
        .appMcpPromptDefinitions()
        .filter((prompt) => prompt.app === app)
        .map(manifestPrompt);
}
