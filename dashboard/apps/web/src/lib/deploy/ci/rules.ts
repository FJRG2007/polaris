/** The repositories a project trusts to deploy it. Callers check access first. Server-only. */

import { Prisma, prisma } from "@polaris/db";
import { ciIssuer, type CiProvider, type CiRule } from "./rule";

export interface CiRuleView {
    id: string;
    provider: CiProvider;
    base: string;
    repository: string;
    branch: string;
    environment: string;
    madeBy: string;
    lastUsedAt: string | null;
    lastRef: string | null;
}

/** The same repository, branch and environment is already trusted here. */
export class CiRuleExists extends Error {}

const SHOWN = {
    id: true,
    provider: true,
    base: true,
    repository: true,
    branch: true,
    environment: true,
    lastUsedAt: true,
    lastRef: true,
    user: { select: { name: true } }
} satisfies Prisma.DeployCiRuleSelect;

function view(row: Prisma.DeployCiRuleGetPayload<{ select: typeof SHOWN }>): CiRuleView {
    const { user, provider, lastUsedAt, ...rest } = row;
    return {
        ...rest,
        provider: provider === "gitlab" ? "gitlab" : "github",
        madeBy: user.name,
        lastUsedAt: lastUsedAt?.toISOString() ?? null
    };
}

export async function listCiRules(projectId: string): Promise<CiRuleView[]> {
    const rows = await prisma.deployCiRule.findMany({
        where: { projectId },
        orderBy: [{ repository: "asc" }, { id: "asc" }],
        select: SHOWN
    });
    return rows.map(view);
}

export async function addCiRule(rule: CiRule, userId: string): Promise<CiRuleView> {
    try {
        const row = await prisma.deployCiRule.create({
            data: { ...rule, userId, issuer: ciIssuer(rule.provider, rule.base) },
            select: SHOWN
        });
        return view(row);
    } catch (caught) {
        if ((caught as { code?: string } | null)?.code === "P2002") throw new CiRuleExists();
        throw caught;
    }
}

/** Stop trusting it. The keys its jobs hold stop with it. */
export async function removeCiRule(projectId: string, id: string): Promise<boolean> {
    const { count } = await prisma.deployCiRule.deleteMany({ where: { id, projectId } });
    return count > 0;
}
