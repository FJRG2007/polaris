/** The repositories whose findings this person sees: every one connected on
 *  this shelf, switched on or not, so a finding does not vanish with a toggle.
 *  Server-only. */

import { prisma } from "@polaris/db";
import { polarScope, polarShelfOrg } from "@/lib/polar/shelf";

export async function securityRepos(user: Parameters<typeof polarShelfOrg>[0]) {
    const scope = polarScope(await polarShelfOrg(user));
    if (!scope) return [];
    return prisma.agentRepo.findMany({
        where: { ownerId: user.id, ...scope },
        select: { id: true, repoFullName: true, enabled: true },
        orderBy: { repoFullName: "asc" }
    });
}
