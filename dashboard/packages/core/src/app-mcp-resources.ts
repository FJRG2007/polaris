/**
 * The MCP resources and prompts an installed app declares in its manifest
 * (docs/addons-delivery.md). Registered when the manifest is read, so the host
 * knows each one's address, words and gate before the app's bundle loads.
 *
 * - A resource is something an assistant reads: an address under the app
 *   (`polaris-app://<id>/...`, with `{name}` parts for a template), a type and
 *   one of the app's own permissions. The bundle supplies its text.
 * - A prompt is a message a person picks in their assistant: words with
 *   `{{argument}}` holes and one of the app's own permissions. It is data only;
 *   no bundle code runs to fill it.
 */

import { appMcpToolPrefix } from "./app-mcp-tools.js";

export const APP_MCP_RESOURCE_SCHEME = "polaris-app://";
export const APP_MCP_RESOURCE_TYPES = ["application/json", "text/plain", "text/markdown"] as const;
export type AppMcpResourceType = (typeof APP_MCP_RESOURCE_TYPES)[number];

export interface AppMcpResourceDefinition {
    /** `<app id with "_" for "-">_<name>`, unique across resources. */
    readonly name: string;
    /** `polaris-app://<id>/<path>`; a `{part}` in the path makes it a template. */
    readonly uri: string;
    readonly title: string;
    readonly description: string;
    readonly mimeType: AppMcpResourceType;
    /** What the caller needs: one of the app's own permissions, also the scope a key must carry. */
    readonly permission: string;
}

export interface AppMcpPromptArgument {
    readonly name: string;
    readonly description: string;
    readonly required: boolean;
}

export interface AppMcpPromptDefinition {
    /** `<app id with "_" for "-">_<name>`, unique across prompts. */
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly permission: string;
    readonly arguments: readonly AppMcpPromptArgument[];
    /** The message, with `{{argument}}` where each argument goes. */
    readonly text: string;
}

export interface RegisteredAppMcpResource extends AppMcpResourceDefinition {
    readonly app: string;
}

export interface RegisteredAppMcpPrompt extends AppMcpPromptDefinition {
    readonly app: string;
}

const store = globalThis as Record<symbol, unknown>;
const resources = (store[Symbol.for("polaris.app-mcp-resources")] ??= new Map()) as Map<string, RegisteredAppMcpResource>;
const prompts = (store[Symbol.for("polaris.app-mcp-prompts")] ??= new Map()) as Map<string, RegisteredAppMcpPrompt>;

const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const PART = /^[a-z0-9-]{1,48}$|^\{[a-zA-Z][a-zA-Z0-9]{0,31}\}$/;
const ARGUMENT = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
const MAX_EACH = 32;
/** The longest value one `{part}` of an address or one prompt argument takes. */
export const APP_MCP_VALUE_MAX = 2000;

/** The parts of a resource address after `polaris-app://<app>/`, or null when it is not one of `app`'s. */
function pathParts(app: string, uri: string): string[] | null {
    const own = `${APP_MCP_RESOURCE_SCHEME}${app}/`;
    if (!uri.startsWith(own) || uri.length > 300) return null;
    const parts = uri.slice(own.length).split("/");
    return parts.length >= 1 && parts.length <= 6 ? parts : null;
}

/** Whether `uri` is an address `app` may declare: its own, with plain or `{name}` parts, each name once. */
export function isAppMcpResourceUri(app: string, uri: string): boolean {
    const parts = pathParts(app, uri);
    if (!parts || !parts.every((part) => PART.test(part))) return false;
    const names = parts.filter((part) => part.startsWith("{"));
    return new Set(names).size === names.length;
}

/** Whether an address has `{part}`s, which makes it a template. */
export function isAppMcpResourceTemplate(uri: string): boolean {
    return uri.includes("{");
}

/**
 * The values an address takes for a declared one, or null when it does not
 * match: each `{part}` one path segment, percent-decoded and bounded.
 */
export function matchAppMcpResource(resource: RegisteredAppMcpResource, uri: string): Record<string, string> | null {
    const declared = pathParts(resource.app, resource.uri);
    const asked = pathParts(resource.app, uri);
    if (!declared || !asked || declared.length !== asked.length) return null;
    const values: Record<string, string> = {};
    for (const [index, part] of declared.entries()) {
        const given = asked[index]!;
        if (!part.startsWith("{")) {
            if (part !== given) return null;
            continue;
        }
        let value: string;
        try {
            value = decodeURIComponent(given);
        } catch {
            return null;
        }
        if (!value || value.length > APP_MCP_VALUE_MAX) return null;
        values[part.slice(1, -1)] = value;
    }
    return values;
}

/** Register (or replace) the resources an app declares; one outside its name, address or permissions is left out. */
export function registerAppMcpResources(app: string, definitions: readonly AppMcpResourceDefinition[]): void {
    for (const [name, resource] of resources) if (resource.app === app) resources.delete(name);
    for (const definition of definitions.slice(0, MAX_EACH)) {
        if (!NAME.test(definition.name) || !definition.name.startsWith(appMcpToolPrefix(app))) continue;
        if (!definition.permission.startsWith(`${app}.`) || !isAppMcpResourceUri(app, definition.uri)) continue;
        if (!APP_MCP_RESOURCE_TYPES.includes(definition.mimeType)) continue;
        resources.set(definition.name, {
            ...definition,
            app,
            title: definition.title.slice(0, 80),
            description: definition.description.slice(0, 500)
        });
    }
}

/** Register (or replace) the prompts an app declares; one whose text names an undeclared argument is left out. */
export function registerAppMcpPrompts(app: string, definitions: readonly AppMcpPromptDefinition[]): void {
    for (const [name, prompt] of prompts) if (prompt.app === app) prompts.delete(name);
    for (const definition of definitions.slice(0, MAX_EACH)) {
        if (!NAME.test(definition.name) || !definition.name.startsWith(appMcpToolPrefix(app))) continue;
        if (!definition.permission.startsWith(`${app}.`)) continue;
        const declared = new Set(definition.arguments.map((argument) => argument.name));
        if (declared.size !== definition.arguments.length || definition.arguments.length > 8) continue;
        if (![...declared].every((name) => ARGUMENT.test(name))) continue;
        if (!holes(definition.text).every((name) => declared.has(name))) continue;
        prompts.set(definition.name, {
            ...definition,
            app,
            title: definition.title.slice(0, 80),
            description: definition.description.slice(0, 500),
            text: definition.text.slice(0, 8000)
        });
    }
}

/** Forget every app's resources and prompts except those of `keep`. */
export function retainAppMcpResources(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const [name, resource] of resources) if (!kept.has(resource.app)) resources.delete(name);
    for (const [name, prompt] of prompts) if (!kept.has(prompt.app)) prompts.delete(name);
}

/** Every declared resource, in the order the apps declared them. */
export function appMcpResourceDefinitions(): RegisteredAppMcpResource[] {
    return [...resources.values()];
}

/** Every declared prompt, in the order the apps declared them. */
export function appMcpPromptDefinitions(): RegisteredAppMcpPrompt[] {
    return [...prompts.values()];
}

/** The argument names a prompt's text has holes for. */
function holes(text: string): string[] {
    return [...text.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)].map((match) => match[1]!);
}

/**
 * A prompt's text with its arguments put in, or the reason it cannot be: a
 * required one missing, one not declared, or one too long. A hole left by an
 * optional argument nobody gave is left empty.
 */
export function renderAppMcpPrompt(
    prompt: Pick<AppMcpPromptDefinition, "arguments" | "text">,
    given: Readonly<Record<string, unknown>>
): { text: string } | { refused: string } {
    const declared = new Map(prompt.arguments.map((argument) => [argument.name, argument]));
    for (const [name, value] of Object.entries(given)) {
        if (!declared.has(name)) return { refused: `${name} is not an argument of this prompt` };
        if (typeof value !== "string" || value.length > APP_MCP_VALUE_MAX) {
            return { refused: `${name} must be text of at most ${APP_MCP_VALUE_MAX} characters` };
        }
    }
    for (const argument of prompt.arguments) {
        if (argument.required && !String(given[argument.name] ?? "").trim()) return { refused: `${argument.name} is required` };
    }
    return {
        text: prompt.text.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (_hole, name: string) => String(given[name] ?? "").trim())
    };
}
