/**
 * Where a person's hooks are kept: one row per scope (`PolarHookSet`), the
 * hooks validated whole before they are written, so what is read back always
 * runs. Every query names the owner.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { POLAR_PROJECT_MOST } from "@/lib/polar/shared";
import * as core from "@polaris/core";
import * as schema from "@/lib/polar/user-hooks/schema";
import type { HookSource } from "@/lib/polar/user-hooks/runner";

export const HOOK_SCOPES = ["account", "repository", "project"] as const;
export type HookScope = (typeof HOOK_SCOPES)[number];

/** Which hooks: the account's, a repository's (owner/name), or a Polar project's (its id). */
export const scopeSchema = z.discriminatedUnion("scope", [
    z.object({ scope: z.literal("account") }),
    z.object({ scope: z.literal("repository"), target: core.repoFullNameSchema.transform((value) => value.toLowerCase()) }),
    z.object({ scope: z.literal("project"), target: z.string().uuid() })
]);
export type HookScopeRef = z.infer<typeof scopeSchema>;

const targetOf = (ref: HookScopeRef) => (ref.scope === "account" ? "" : ref.target);

export interface StoredHookSet {
    readonly scope: HookScope;
    readonly target: string;
    readonly hooks: schema.HooksConfig;
    readonly updatedAt: string;
}

export type SaveRefusal = schema.ParseRefusal | { readonly problem: "not_found" };

function rowOf(row: { scope: string; target: string; hooks: unknown; updatedAt: Date }): StoredHookSet {
    return {
        scope: (HOOK_SCOPES as readonly string[]).includes(row.scope) ? (row.scope as HookScope) : "account",
        target: row.target,
        // Stored whole and valid; read leniently all the same, so a row from an
        // older shape still runs what it can.
        hooks: schema.readHooksConfig(row.hooks).config,
        updatedAt: row.updatedAt.toISOString()
    };
}

/** Every hook set of the person's, account first. Bounded by the scopes they can name. */
export async function listHookSets(ownerId: string): Promise<StoredHookSet[]> {
    const rows = await prisma.polarHookSet.findMany({
        where: { ownerId },
        select: { scope: true, target: true, hooks: true, updatedAt: true },
        orderBy: [{ scope: "asc" }, { target: "asc" }],
        take: 500
    });
    return rows.map(rowOf);
}

/** Saves one scope's hooks; an empty config removes the row. */
export async function saveHookSet(ownerId: string, ref: HookScopeRef, text: string): Promise<StoredHookSet | null | SaveRefusal> {
    const parsed = schema.parseHooksText(text);
    if ("problem" in parsed) return parsed;
    const target = targetOf(ref);
    if (ref.scope === "project") {
        const project = await prisma.polarProject.findFirst({ where: { id: ref.target, ownerId }, select: { id: true } });
        if (!project) return { problem: "not_found" };
    }
    if (schema.handlerCount(parsed.hooks) === 0) {
        await prisma.polarHookSet.deleteMany({ where: { ownerId, scope: ref.scope, target } });
        return null;
    }
    const row = await prisma.polarHookSet.upsert({
        where: { ownerId_scope_target: { ownerId, scope: ref.scope, target } },
        create: { ownerId, scope: ref.scope, target, hooks: parsed.hooks as object },
        update: { hooks: parsed.hooks as object },
        select: { scope: true, target: true, hooks: true, updatedAt: true }
    });
    return rowOf(row);
}

/** The hook sets that apply in one place, the account's first. */
export async function hookSourcesFor(
    ownerId: string,
    where: { repository?: string | null; projectId?: string | null }
): Promise<HookSource[]> {
    const scopes: { scope: HookScope; target: string }[] = [{ scope: "account", target: "" }];
    if (where.repository) scopes.push({ scope: "repository", target: where.repository.toLowerCase() });
    if (where.projectId) scopes.push({ scope: "project", target: where.projectId });
    const rows = await prisma.polarHookSet.findMany({
        where: { ownerId, OR: scopes },
        select: { scope: true, target: true, hooks: true, updatedAt: true }
    });
    const order = (scope: string) => HOOK_SCOPES.indexOf(scope as HookScope);
    return rows
        .map(rowOf)
        .sort((a, b) => order(a.scope) - order(b.scope))
        .map((row) => ({ label: row.scope === "account" ? "account" : `${row.scope} ${row.target}`, config: row.hooks }));
}

/** The person's own Polar projects, for the scope picker. Bounded by how many one may keep. */
export async function listHookProjects(ownerId: string): Promise<{ id: string; name: string }[]> {
    return prisma.polarProject.findMany({
        where: { ownerId },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
        take: POLAR_PROJECT_MOST
    });
}
