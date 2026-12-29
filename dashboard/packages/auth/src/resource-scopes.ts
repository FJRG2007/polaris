/**
 * Which limits apply to a person: their own, their groups', and those of every
 * policy attached to any of the principals they resolve to.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { perRequest } from "./request-cache.js";
import { principalsOfUser } from "./policies.js";

/** Every limit that applies to an account, over every app, read once per
 *  request: the frame asks about several apps to draw one page. Null for an
 *  administrator, who is never limited. */
const scopeRowsOf = perRequest(async function scopeRowsOf(userId: string) {
    const account = await prisma.user.findUnique({
        where: { id: userId },
        select: { isAdmin: true }
    });
    if (account?.isAdmin) return null;
    const principals = await principalsOfUser(userId);
    const attached = await prisma.policyAttachment.findMany({
        where: { OR: principals },
        select: { policyId: true }
    });
    return prisma.resourceScope.findMany({
        where: {
            OR: [
                ...principals,
                {
                    principalType: "policy",
                    principalId: { in: attached.map((row) => row.policyId) }
                }
            ]
        },
        select: { app: true, entries: true }
    });
});

/** The limit on `app` for this account, or null when it has none. Administrators
 *  are never limited, as everywhere else. */
export const scopeFor = perRequest(async function scopeFor(
    userId: string,
    app: core.ScopableApp
): Promise<core.ResolvedScope | null> {
    const rows = await scopeRowsOf(userId);
    if (!rows) return null;
    return core.mergeScopes(
        app,
        rows.filter((row) => row.app === app).map((row) => row.entries)
    );
});

/** The limits written on one principal itself, by app. */
export async function scopesOn(
    principalType: core.ScopePrincipalType,
    principalId: string
): Promise<Map<string, core.ScopeEntry[]>> {
    const rows = await prisma.resourceScope.findMany({
        where: { principalType, principalId },
        select: { app: true, entries: true }
    });
    return new Map(rows.map((row) => [row.app, core.parseScopeEntries(row.entries)]));
}

/** Write one principal's limit on an app; `null` lifts it. */
export async function setScope(input: {
    principalType: core.ScopePrincipalType;
    principalId: string;
    app: core.ScopableApp;
    entries: readonly core.ScopeEntry[] | null;
    updatedById: string;
}): Promise<void> {
    const { principalType, principalId, app } = input;
    if (input.entries === null) {
        await prisma.resourceScope.deleteMany({ where: { principalType, principalId, app } });
        return;
    }
    const entries = JSON.stringify(
        input.entries.map((entry) => ({
            id: entry.id,
            features: core.scopeFeatures(app, entry.features)
        }))
    );
    await prisma.resourceScope.upsert({
        where: { principalType_principalId_app: { principalType, principalId, app } },
        create: { principalType, principalId, app, entries, updatedById: input.updatedById },
        update: { entries, updatedById: input.updatedById }
    });
}
