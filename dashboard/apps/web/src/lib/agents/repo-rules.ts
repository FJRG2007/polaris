/**
 * A repository's event rules that became automations (see `rule-move`): what
 * Polar's code review lists on the repository, since the Automations list leaves
 * them out. Read only; the automation stays the one that runs them.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";

export interface RepoRuleView {
    readonly automationId: string;
    readonly trigger: string;
    readonly enabled: boolean;
    /** Whether this person's own shelf holds it, so its editor opens for them. */
    readonly own: boolean;
}

const LIMIT = 100;

export async function listRepoRules(repoId: string, userId: string): Promise<RepoRuleView[]> {
    const rules = await prisma.agentAutomation.findMany({
        where: { repoId, movedToId: { not: null } },
        orderBy: { id: "asc" },
        take: LIMIT,
        select: { movedToId: true, trigger: true }
    });
    if (rules.length === 0) return [];
    const automations = await prisma.automation.findMany({
        where: { id: { in: rules.map((rule) => rule.movedToId!) } },
        select: { id: true, enabled: true, userId: true, orgId: true }
    });
    const byId = new Map(automations.map((row) => [row.id, row]));
    return rules.flatMap((rule) => {
        const found = byId.get(rule.movedToId!);
        // Deleted since it moved: nothing runs, so nothing is listed.
        if (!found) return [];
        return [
            {
                automationId: found.id,
                trigger: rule.trigger,
                enabled: found.enabled,
                own: !found.orgId && found.userId === userId
            }
        ];
    });
}
