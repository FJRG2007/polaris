/**
 * One app's access on a credential as a single choice - none, read, or read
 * and write - over the same permission scopes MCP tokens and API keys carry.
 * Nothing new is stored: a level is a name for a set of scopes, so a key keeps
 * exactly the scopes it was given, and one ticked by hand that no level
 * describes reads as a custom choice rather than being rewritten.
 *
 * The same levels name an MCP connection's scopes, which include finer cuts
 * that are not permissions (`mail.read`, `mail.send`), so every function takes
 * the expansion the credential's own vocabulary uses; a key's is the default.
 *
 * Client-safe and pure; the picker and its tests read it.
 */

import { expandPermissions, type Permission } from "@polaris/core";

export type ScopeLevel = "none" | "read" | "write";

/** The scopes that make up each level of one app. Scopes of the app that are
 *  in neither (managing storage connections) stay boxes of their own. */
export interface ScopeLevels<S extends string = Permission> {
    readonly read: readonly S[];
    readonly write: readonly S[];
}

/** Completes a set of scopes with what its members imply. */
export type ScopeExpander<S extends string> = (scopes: readonly S[]) => readonly S[];

const expandKeyScopes: ScopeExpander<Permission> = (scopes) => expandPermissions(scopes);

function levelScopes<S extends string>(levels: ScopeLevels<S>): Set<S> {
    return new Set([...levels.read, ...levels.write]);
}

function sameSet<S extends string>(left: ReadonlySet<S>, right: ReadonlySet<S>): boolean {
    return left.size === right.size && [...left].every((scope) => right.has(scope));
}

/**
 * The level a set of scopes amounts to, or null when it is none of them -
 * write without read's own scopes, or half of write. `scopes` is what the key
 * carries, implied scopes included or not: it is expanded here.
 */
export function levelOf<S extends string = Permission>(
    levels: ScopeLevels<S>,
    scopes: readonly S[],
    expand: ScopeExpander<S> = expandKeyScopes as unknown as ScopeExpander<S>
): ScopeLevel | null {
    const own = levelScopes(levels);
    const held = new Set(expand(scopes).filter((scope) => own.has(scope)));
    if (held.size === 0) return "none";
    const of = (list: readonly S[]) => new Set(expand(list).filter((scope) => own.has(scope)));
    if (sameSet(held, of(levels.read))) return "read";
    if (sameSet(held, of(levels.write))) return "write";
    return null;
}

/** `selected` with this app set to `level`; every other scope is kept as it was. */
export function withLevel<S extends string = Permission>(
    selected: readonly S[],
    levels: ScopeLevels<S>,
    level: ScopeLevel
): S[] {
    const own = levelScopes(levels);
    const kept = selected.filter((scope) => !own.has(scope));
    const added = level === "none" ? [] : level === "read" ? levels.read : levels.write;
    return [...kept, ...added.filter((scope) => !kept.includes(scope))];
}
