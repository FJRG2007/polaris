/**
 * The `polaris_search` providers an installed app declares in its manifest
 * (docs/addons-delivery.md): an id under the app, the word for what it finds,
 * and the one permission of the app's own a caller needs. Registered when the
 * manifest is read, so the host knows a provider's gate before the app's bundle
 * loads; the bundle only answers, and every hit is checked before a caller
 * sees it.
 */

import { z } from "zod";
import { appMcpToolPrefix } from "./app-mcp-tools.js";

export interface AppMcpSearchDefinition {
    /** `<app id>.<what>`, unique across providers. */
    readonly id: string;
    /** What its hits are, in a word or two ("table", "product"), when a hit does not say. */
    readonly kind: string;
    /** What the caller needs: one of the app's own permissions, also the scope a key must carry. */
    readonly permission: string;
}

export interface RegisteredAppMcpSearch extends AppMcpSearchDefinition {
    readonly app: string;
}

const registry = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.app-mcp-search")] ??= new Map()) as Map<
    string,
    RegisteredAppMcpSearch
>;

const MAX_PROVIDERS = 8;

/** Whether `id` is a provider id `app` may declare. */
export function isAppMcpSearchId(app: string, id: string): boolean {
    return id.startsWith(`${app}.`) && /^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9-]{0,47}$/.test(id);
}

/**
 * Register (or replace) the providers an app declares. One outside the app's
 * id or behind a permission that is not the app's is left out.
 */
export function registerAppMcpSearch(app: string, definitions: readonly AppMcpSearchDefinition[]): void {
    for (const [id, provider] of registry) if (provider.app === app) registry.delete(id);
    for (const definition of definitions.slice(0, MAX_PROVIDERS)) {
        if (!isAppMcpSearchId(app, definition.id) || !definition.permission.startsWith(`${app}.`)) continue;
        registry.set(definition.id, { ...definition, app, kind: definition.kind.slice(0, 40) });
    }
}

/** Forget every app's providers except those of `keep`. */
export function retainAppMcpSearch(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const [id, provider] of registry) if (!kept.has(provider.app)) registry.delete(id);
}

/** Every declared provider, in the order the apps declared them. */
export function appMcpSearchDefinitions(): RegisteredAppMcpSearch[] {
    return [...registry.values()];
}

/** The most hits one provider hands in, whatever limit it is asked for. */
export const APP_MCP_SEARCH_MAX_HITS = 50;

/** One hit as an app's bundle may answer it; `next` may only name the app's own tools. */
function hitSchema(app: string) {
    const prefix = appMcpToolPrefix(app);
    return z.object({
        id: z.string().min(1).max(200),
        name: z.string().min(1).max(200),
        kind: z.string().min(1).max(40).optional(),
        where: z.string().max(200).nullable().optional(),
        keywords: z.array(z.string().max(80).nullish()).max(8).optional(),
        next: z
            .array(
                z.object({
                    tool: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/).refine((tool) => tool.startsWith(prefix)),
                    args: z.record(z.string().max(64), z.union([z.string().max(500), z.number(), z.boolean(), z.null()])).optional()
                })
            )
            .max(4)
            .default([])
    });
}

export interface AppMcpSearchHit {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly where?: string | null;
    readonly keywords?: readonly string[];
    readonly next: readonly { readonly tool: string; readonly args?: Readonly<Record<string, unknown>> }[];
}

/**
 * A provider's answer, checked: the hits that match the shape, at most
 * `limit` of them, each with the declared kind when it named none. A hit
 * off the shape is dropped, never the whole answer.
 */
export function parseAppMcpSearchHits(provider: RegisteredAppMcpSearch, value: unknown, limit: number): AppMcpSearchHit[] {
    if (!Array.isArray(value)) return [];
    const schema = hitSchema(provider.app);
    const hits: AppMcpSearchHit[] = [];
    for (const item of value.slice(0, Math.min(limit, APP_MCP_SEARCH_MAX_HITS))) {
        const parsed = schema.safeParse(item);
        if (!parsed.success) continue;
        const { keywords, ...hit } = parsed.data;
        const words = keywords?.filter((word): word is string => Boolean(word));
        hits.push({ ...hit, kind: hit.kind ?? provider.kind, ...(words?.length ? { keywords: words } : {}) });
    }
    return hits;
}
