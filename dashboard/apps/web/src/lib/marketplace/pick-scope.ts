/**
 * Who a marketplace model is added for, and the key its picks are stored under.
 * Pure and client-safe: the permission check that goes with each scope lives
 * in `picks.ts`.
 */

import { z } from "zod";

export const pickScopeSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("account") }),
    z.object({ kind: z.literal("org"), orgId: z.string().uuid() }),
    z.object({ kind: z.literal("instance") })
]);

export type PickScope = z.infer<typeof pickScopeSchema>;

/** The scope's stored key; one row per key and catalog entry. */
export function ownerKeyOf(scope: PickScope, userId: string): string {
    if (scope.kind === "instance") return "instance";
    return scope.kind === "org" ? `org:${scope.orgId}` : `account:${userId}`;
}

/** The scopes that cover one person: themselves, each organization, everybody. */
export function ownerKeysFor(userId: string, orgIds: readonly string[]): string[] {
    return ["instance", `account:${userId}`, ...orgIds.map(id => `org:${id}`)];
}
