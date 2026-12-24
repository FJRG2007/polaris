/**
 * Where a Polar control is set, and how the scopes that apply to one call
 * combine.
 *
 * Three scopes, the same keys the marketplace stores its picks under
 * (`ownerKeyOf` in `lib/marketplace/pick-scope.ts`): `instance` for everybody,
 * `org:<id>` for an organization's people and the keys made for it, and
 * `account:<userId>` for one person. A call is under every scope in its chain,
 * widest first.
 *
 * Two ways a chain resolves:
 *
 * - `narrow` for a setting that has one value (a ceiling, a switch, an allow
 *   list): each scope can only tighten what the scope above it left, so an
 *   account never gets more than its organization allows, nor an organization
 *   more than the instance.
 * - `stack` for rules that add up (budgets, guardrails): every rule from every
 *   scope applies, and the first one that refuses decides.
 *
 * Pure and client-safe. Who may change a scope is decided where the write
 * happens, not here.
 */

import { z } from "zod";
import { ownerKeyOf } from "@/lib/marketplace/pick-scope";

/** A scope's stored key. */
export type PolarScope = "instance" | `org:${string}` | `account:${string}`;

/** A scope taken apart. */
export type PolarScopeParts =
    { kind: "instance" } | { kind: "org"; orgId: string } | { kind: "account"; userId: string };

const uuid = z.string().uuid();

/** The parts of a stored scope key, or null for anything that is not one. */
export function parsePolarScope(value: string): PolarScopeParts | null {
    if (value === "instance") return { kind: "instance" };
    const colon = value.indexOf(":");
    if (colon < 0) return null;
    const kind = value.slice(0, colon);
    const id = value.slice(colon + 1);
    if (!uuid.safeParse(id).success) return null;
    if (kind === "org") return { kind: "org", orgId: id };
    if (kind === "account") return { kind: "account", userId: id };
    return null;
}

/** A scope key arriving from outside: a form, an action, a query string. */
export const polarScopeSchema = z
    .string()
    .trim()
    .refine((value) => parsePolarScope(value) !== null, { message: "Not a Polar scope." })
    .transform((value) => value as PolarScope);

/** The stored key of a scope given as parts. */
export function polarScopeOf(parts: PolarScopeParts): PolarScope {
    if (parts.kind === "instance") return ownerKeyOf({ kind: "instance" }, "") as PolarScope;
    if (parts.kind === "org")
        return ownerKeyOf({ kind: "org", orgId: parts.orgId }, "") as PolarScope;
    return ownerKeyOf({ kind: "account" }, parts.userId) as PolarScope;
}

/**
 * The scopes one call is under, widest first: the instance, the organization it
 * acts for when there is one, then the person. The organization is the one the
 * credential was made for, or the shelf the person is working from; it must
 * already have been checked against their memberships.
 */
export function scopesFor(userId: string, actingOrgId: string | null): PolarScope[] {
    const chain: PolarScope[] = [polarScopeOf({ kind: "instance" })];
    if (actingOrgId) chain.push(polarScopeOf({ kind: "org", orgId: actingOrgId }));
    chain.push(polarScopeOf({ kind: "account", userId }));
    return chain;
}

/** The value a scope set, by scope; a scope with nothing set is absent. */
export type ScopedValues<T> = Readonly<Partial<Record<PolarScope, T>>>;

/** What a narrowed setting came to, and the scope whose value decided it. */
export interface Narrowed<T> {
    value: T;
    decidedBy: PolarScope;
}

/**
 * One setting down a chain. `tighten(outer, inner)` returns the stricter of
 * the two; returning `outer` itself means the inner scope changed nothing, so
 * `decidedBy` stays with the scope above. Null when no scope set anything:
 * the caller's default applies, which is today's behavior.
 */
export function narrow<T>(
    chain: readonly PolarScope[],
    values: ScopedValues<T>,
    tighten: (outer: T, inner: T) => T
): Narrowed<T> | null {
    let result: Narrowed<T> | null = null;
    for (const scope of chain) {
        if (!Object.prototype.hasOwnProperty.call(values, scope)) continue;
        const value = values[scope] as T;
        if (result === null) {
            result = { value, decidedBy: scope };
            continue;
        }
        const tightened = tighten(result.value, value);
        if (!Object.is(tightened, result.value)) result = { value: tightened, decidedBy: scope };
    }
    return result;
}

/** One rule and the scope it came from. */
export interface Stacked<T> {
    scope: PolarScope;
    rule: T;
}

/**
 * Every rule that applies to a call, widest scope first and each scope's rules
 * in the order given, so the instance's rules are checked before anything an
 * organization or a person added.
 */
export function stack<T>(
    chain: readonly PolarScope[],
    rules: ScopedValues<readonly T[]>
): Stacked<T>[] {
    const out: Stacked<T>[] = [];
    for (const scope of chain) {
        for (const rule of rules[scope] ?? []) out.push({ scope, rule });
    }
    return out;
}

/** The smaller of two optional ceilings, where null is no ceiling. */
export function tighterCeiling(outer: number | null, inner: number | null): number | null {
    if (inner === null) return outer;
    if (outer === null) return inner;
    return inner < outer ? inner : outer;
}

/** A switch that can only be turned off further down: on only while every scope allows it. */
export function tighterSwitch(outer: boolean, inner: boolean): boolean {
    return outer && !inner ? inner : outer;
}
