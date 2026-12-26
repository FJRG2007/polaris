/**
 * Limiting an app to some of its things.
 *
 * A grant adds reach; a limit is the ceiling: once a principal (a person, a
 * group, or whoever a policy is attached to) is limited in an app, they reach
 * exactly the listed resources with exactly the listed features, whatever their
 * role, project membership or shares say. Several limits add up. Nobody limited
 * anywhere keeps what they had.
 *
 * An app plugs in with one entry here, a picker source on the server, and a
 * check of `scopeFor` wherever it decides who may open one of its things.
 */

import { z } from "zod";

export const SCOPABLE_APPS = {
    analytics: { features: ["view", "export", "edit", "manage"] }
} as const;

export type ScopableApp = keyof typeof SCOPABLE_APPS;

export const SCOPABLE_APP_IDS = Object.keys(SCOPABLE_APPS) as ScopableApp[];

export const SCOPE_PRINCIPAL_TYPES = ["user", "group", "policy"] as const;

export type ScopePrincipalType = (typeof SCOPE_PRINCIPAL_TYPES)[number];

/** How many resources one limit can name. */
export const MAX_SCOPE_ENTRIES = 500;

export const scopeEntrySchema = z.object({
    id: z.string().min(1).max(200),
    features: z.array(z.string().max(32)).max(16)
});

export type ScopeEntry = z.infer<typeof scopeEntrySchema>;

export const scopeEntriesSchema = z.array(scopeEntrySchema).max(MAX_SCOPE_ENTRIES);

/** A limit resolved: resource id to the features held on it. */
export type ResolvedScope = ReadonlyMap<string, ReadonlySet<string>>;

/** A stored limit read back. A rotten row names nothing rather than everything. */
export function parseScopeEntries(raw: string): ScopeEntry[] {
    try {
        const parsed = scopeEntriesSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : [];
    } catch {
        return [];
    }
}

/** Only the app's own features, `view` always among them: a resource nobody can
 *  open is not one they were given. */
export function scopeFeatures(app: ScopableApp, features: Iterable<string>): string[] {
    const wanted = new Set([...features, "view"]);
    return SCOPABLE_APPS[app].features.filter((feature) => wanted.has(feature));
}

/** Every limit that applies, added up; null when none applies. */
export function mergeScopes(app: ScopableApp, rows: readonly string[]): ResolvedScope | null {
    if (rows.length === 0) return null;
    const merged = new Map<string, Set<string>>();
    for (const row of rows) {
        for (const entry of parseScopeEntries(row)) {
            const held = merged.get(entry.id) ?? new Set<string>();
            for (const feature of scopeFeatures(app, entry.features)) held.add(feature);
            merged.set(entry.id, held);
        }
    }
    return merged;
}
