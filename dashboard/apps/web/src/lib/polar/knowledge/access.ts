/**
 * Who may read a collection. Every route, action, tool and agent run asks here,
 * at the moment of the call, about the person it is running as.
 *
 * Server-only.
 */

import { db } from "./db";
import { prisma } from "@polaris/db";
import type { KnowledgeRole } from "./shared";
import { grantedCapability, grantedSubjects } from "@/lib/access/grants";

/** More collections than one person's list or search reaches. */
const REACH_MOST = 500;

/** Whether the owner still stands where the collection was made: a personal
 *  one always, an organization's only while its owner belongs to it. */
async function ownerStands(ownerId: string, orgId: string | null): Promise<boolean> {
    if (!orgId) return true;
    const [member, org] = await Promise.all([
        prisma.organizationMember.findUnique({
            where: { orgId_userId: { orgId, userId: ownerId } },
            select: { userId: true }
        }),
        prisma.organization.findUnique({ where: { id: orgId }, select: { ownerId: true } })
    ]);
    return member !== null || org?.ownerId === ownerId;
}

/** What this account may do with one collection; null is nothing. */
export async function knowledgeRole(userId: string, knowledgeId: string): Promise<KnowledgeRole | null> {
    const row = await db.polarKnowledge.findUnique({
        where: { id: knowledgeId },
        select: { ownerId: true, orgId: true }
    });
    if (!row) return null;
    if (row.ownerId === userId && (await ownerStands(userId, row.orgId))) return "owner";
    const held = await grantedCapability(userId, "polar.knowledge" as never, knowledgeId);
    return held === "edit" || held === "view" ? held : null;
}

/** Every collection this account reaches, its own and the ones shared with it. */
export async function reachableKnowledge(userId: string): Promise<Map<string, KnowledgeRole>> {
    const [own, shared] = await Promise.all([
        db.polarKnowledge.findMany({
            where: { ownerId: userId },
            select: { id: true, orgId: true },
            take: REACH_MOST
        }),
        grantedSubjects(userId, "polar.knowledge" as never)
    ]);
    const out = new Map<string, KnowledgeRole>();
    for (const [id, held] of [...shared].slice(0, REACH_MOST)) {
        if (held === "edit" || held === "view") out.set(id, held);
    }
    const stands = new Map<string | null, boolean>();
    for (const row of own) {
        if (!stands.has(row.orgId)) stands.set(row.orgId, await ownerStands(userId, row.orgId));
        if (stands.get(row.orgId)) out.set(row.id, "owner");
    }
    return out;
}
