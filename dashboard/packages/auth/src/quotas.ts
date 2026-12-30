/**
 * How many of an app's things an account may hold, and the values set for it on
 * the account, its groups and its policies.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { perRequest } from "./request-cache.js";
import { principalsOfUser } from "./policies.js";

/** Every quota that applies to an account, by limit id, read once per request.
 *  Empty for an administrator, who is never limited. */
export const quotasFor = perRequest(async function quotasFor(
    userId: string
): Promise<ReadonlyMap<string, number>> {
    const account = await prisma.user.findUnique({
        where: { id: userId },
        select: { isAdmin: true }
    });
    if (account?.isAdmin) return new Map();
    const principals = await principalsOfUser(userId);
    const attached = await prisma.policyAttachment.findMany({
        where: { OR: principals },
        select: { policyId: true }
    });
    const rows = await prisma.resourceQuota.findMany({
        where: {
            OR: [
                ...principals,
                {
                    principalType: "policy",
                    principalId: { in: attached.map((row) => row.policyId) }
                }
            ]
        },
        select: { limitId: true, principalType: true, amount: true }
    });
    const out = new Map<string, number>();
    for (const limitId of new Set(rows.map((row) => row.limitId))) {
        const amount = core.effectiveQuota(rows.filter((row) => row.limitId === limitId));
        if (amount !== null) out.set(limitId, amount);
    }
    return out;
});

/** The quotas written on one principal itself. */
export async function quotasOn(
    principalType: core.ScopePrincipalType,
    principalId: string
): Promise<Map<string, number>> {
    const rows = await prisma.resourceQuota.findMany({
        where: { principalType, principalId },
        select: { limitId: true, amount: true }
    });
    return new Map(rows.map((row) => [row.limitId, row.amount]));
}

/** Set one principal's quota; `null` lifts it. */
export async function setQuota(input: {
    principalType: core.ScopePrincipalType;
    principalId: string;
    limitId: string;
    amount: number | null;
    updatedById: string;
}): Promise<void> {
    const { principalType, principalId, limitId, amount, updatedById } = input;
    if (amount === null) {
        await prisma.resourceQuota.deleteMany({ where: { principalType, principalId, limitId } });
        return;
    }
    await prisma.resourceQuota.upsert({
        where: { principalType_principalId_limitId: { principalType, principalId, limitId } },
        create: { principalType, principalId, limitId, amount, updatedById },
        update: { amount, updatedById }
    });
}
