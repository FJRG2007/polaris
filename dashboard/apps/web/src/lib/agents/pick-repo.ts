/**
 * A repository picked in any start dialog, as the agent row the work runs on.
 * The pickers list what the person's GitHub accounts reach, so a pick can be
 * one with no row yet: it gets its row here, or the reason it cannot.
 */

import { prisma } from "@polaris/db";
import { githubRepoOf } from "@/lib/agents/repo-ref";
import { getTranslations } from "@/lib/i18n/request";
import { connectSessionRepo } from "@/lib/agents/reachable-repos";
import { installGapMessage, type GithubInstallGap } from "@/lib/github-app-reach";

export interface PickRefusal {
    readonly error: string;
    readonly githubGap?: GithubInstallGap;
}

/** Set up `fullName` for work, or say in the reader's words why not. */
export async function connectPickedRepo(
    ownerId: string,
    fullName: string
): Promise<{ id: string; name: string } | PickRefusal> {
    const result = await connectSessionRepo(ownerId, fullName);
    if ("id" in result) return result;
    const t = await getTranslations("agents");
    if (result.kind === "gap") {
        const message = installGapMessage(result.gap, fullName);
        return { error: t(message.key, message.values), githubGap: result.gap };
    }
    return {
        error:
            result.kind === "unchecked" ? t("errors.accessUnchecked") : t("errors.unreachableRepo")
    };
}

/** The row a picker's reference names - an id of this person's or a `github:`
 *  reference - or null for an id that is not theirs. */
export async function pickedRepo(
    ownerId: string,
    ref: string
): Promise<{ id: string } | PickRefusal | null> {
    const fullName = githubRepoOf(ref);
    if (fullName) return connectPickedRepo(ownerId, fullName);
    return prisma.agentRepo.findFirst({ where: { id: ref, ownerId }, select: { id: true } });
}
