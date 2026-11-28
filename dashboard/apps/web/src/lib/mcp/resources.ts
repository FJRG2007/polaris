/**
 * MCP resources and prompts, as this server speaks them (MCP 2025-06-18,
 * "Server features": resources and prompts).
 *
 * - `resources/list` names the resources with a fixed address,
 *   `resources/templates/list` the ones with `{part}`s (RFC 6570 level 1), and
 *   `resources/read` answers one address as text.
 * - `prompts/list` names the prompts and their arguments, `prompts/get` hands
 *   one back as a user message with the arguments put in.
 *
 * Each is behind a scope exactly as a tool is: a caller who may not use it is
 * not shown it, and reading or getting one it may not use is answered as if it
 * did not exist, so a key learns nothing about what it cannot reach. Neither
 * list is paged: they are short by construction (each app declares at most a
 * few dozen), so the whole list is one page and no `nextCursor` is sent.
 *
 * Server-only.
 */

import { z } from "zod";
import type { McpCaller } from "./protocol";
import type { McpScope } from "./scope-table";

/** A resource's text, at most this long; a longer one is refused rather than cut mid-document. */
export const MCP_RESOURCE_MAX_TEXT = 512 * 1024;

/** `resources/read` on an address nobody answers (the spec's own code). */
export const RPC_RESOURCE_NOT_FOUND = -32002;

export interface McpResource {
    /** A fixed address, or a template with `{part}`s. */
    readonly uri: string;
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly mimeType: string;
    readonly scope: McpScope;
    /** The values this address takes, or null when it is not one of this resource's. */
    match(uri: string): Record<string, string> | null;
    /** Its text for that address; a thrown `McpRefusal` is the reason given back. */
    read(values: Record<string, string>, caller: McpCaller): Promise<string>;
}

export interface McpPrompt {
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly arguments: readonly { name: string; description?: string; required: boolean }[];
    readonly scope: McpScope;
    /** The message, or the reason it cannot be made from these arguments. */
    get(args: Readonly<Record<string, unknown>>, caller: McpCaller): Promise<{ text: string } | { refused: string }>;
}

/** What this server offers besides its tools. */
export interface McpServerFeatures {
    readonly resources: readonly McpResource[];
    readonly prompts: readonly McpPrompt[];
}

export const NO_FEATURES: McpServerFeatures = { resources: [], prompts: [] };

const readParams = z.object({ uri: z.string().min(1).max(2048) });
const getParams = z.object({
    name: z.string().min(1).max(64),
    arguments: z.record(z.string().max(64), z.string()).optional()
});

type Answer = { result: unknown } | { error: { code: number; message: string } };

function isTemplate(resource: McpResource): boolean {
    return resource.uri.includes("{");
}

function describe(resource: McpResource, key: "uri" | "uriTemplate") {
    return {
        [key]: resource.uri,
        name: resource.name,
        ...(resource.title ? { title: resource.title } : {}),
        ...(resource.description ? { description: resource.description } : {}),
        mimeType: resource.mimeType
    };
}

/**
 * Answer a resources or prompts method, or null when `method` is neither.
 * `mayUse` is the scope check tools use, so a resource is gated by the same rule.
 */
export async function answerServerFeature(
    method: string,
    params: Record<string, unknown>,
    features: McpServerFeatures,
    caller: McpCaller,
    mayUse: (scope: McpScope) => boolean
): Promise<Answer | null> {
    // A capability this server did not announce on initialize is a method it does not have.
    if (method.startsWith("resources/") && features.resources.length === 0) return null;
    if (method.startsWith("prompts/") && features.prompts.length === 0) return null;
    const resources = features.resources.filter((resource) => mayUse(resource.scope));
    const prompts = features.prompts.filter((prompt) => mayUse(prompt.scope));
    switch (method) {
        case "resources/list":
            return { result: { resources: resources.filter((one) => !isTemplate(one)).map((one) => describe(one, "uri")) } };
        case "resources/templates/list":
            return { result: { resourceTemplates: resources.filter(isTemplate).map((one) => describe(one, "uriTemplate")) } };
        case "resources/read": {
            const parsed = readParams.safeParse(params);
            if (!parsed.success) return { error: { code: -32602, message: "uri: an address is required" } };
            const { uri } = parsed.data;
            for (const resource of resources) {
                const values = resource.match(uri);
                if (!values) continue;
                const text = await resource.read(values, caller);
                if (text.length > MCP_RESOURCE_MAX_TEXT) throw new Error(`${resource.name} answered more than its limit`);
                return { result: { contents: [{ uri, mimeType: resource.mimeType, text }] } };
            }
            return { error: { code: RPC_RESOURCE_NOT_FOUND, message: `There is no resource at ${uri}` } };
        }
        case "prompts/list":
            return {
                result: {
                    prompts: prompts.map((prompt) => ({
                        name: prompt.name,
                        ...(prompt.title ? { title: prompt.title } : {}),
                        ...(prompt.description ? { description: prompt.description } : {}),
                        arguments: prompt.arguments.map((argument) => ({
                            name: argument.name,
                            ...(argument.description ? { description: argument.description } : {}),
                            required: argument.required
                        }))
                    }))
                }
            };
        case "prompts/get": {
            const parsed = getParams.safeParse(params);
            if (!parsed.success) return { error: { code: -32602, message: "name: a prompt name is required; arguments are text" } };
            const prompt = prompts.find((candidate) => candidate.name === parsed.data.name);
            if (!prompt) return { error: { code: -32602, message: `There is no prompt called ${parsed.data.name}` } };
            const made = await prompt.get(parsed.data.arguments ?? {}, caller);
            if ("refused" in made) return { error: { code: -32602, message: made.refused } };
            return {
                result: {
                    ...(prompt.description ? { description: prompt.description } : {}),
                    messages: [{ role: "user", content: { type: "text", text: made.text } }]
                }
            };
        }
        default:
            return null;
    }
}
