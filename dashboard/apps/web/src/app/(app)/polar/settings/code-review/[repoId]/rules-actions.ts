"use server";

/** A repository's rules: saving them, and whether GitHub requires the check. */

import { z } from "zod";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { rulesSchema } from "@polaris/core";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { requirePermission } from "@/lib/session";
import { writeStoredRules } from "@/lib/rules/store";
import { getTranslations } from "@/lib/i18n/request";
import { getAgentRepo } from "@/lib/agents/agent-repo-service";
import { enforceOpenPulls, requireRulesCheck, type RequiredState } from "@/lib/rules/enforce";

async function ownRepo(repoId: string) {
    const user = await requirePermission("agents.manage");
    if (user.viewingAs) return null;
    return getAgentRepo(user.id, repoId, await polarShelfOrg(user));
}

export async function saveRepoRulesAction(input: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("agents");
    const parsed = z.object({ repoId: z.string().uuid(), rules: rulesSchema }).safeParse(input);
    if (!parsed.success) return { error: t("guardrails.errors.invalid") };
    const repo = await ownRepo(parsed.data.repoId);
    if (!repo) return { error: t("guardrails.errors.notFound") };
    await writeStoredRules(repo.id, parsed.data.rules);
    // Open pull requests are held to the new list without waiting for a push.
    after(() => enforceOpenPulls(repo.repoFullName));
    revalidatePath(`/polar/settings/code-review/${repo.id}/rules`);
    return {};
}

/** With `required` absent, only asks. */
export async function rulesRequirementAction(input: unknown): Promise<RequiredState> {
    const t = await getTranslations("agents");
    const parsed = z.object({ repoId: z.string().uuid(), required: z.boolean().optional() }).safeParse(input);
    if (!parsed.success) return { error: t("guardrails.errors.invalid") };
    const repo = await ownRepo(parsed.data.repoId);
    if (!repo) return { error: t("guardrails.errors.notFound") };
    return requireRulesCheck(repo.repoFullName, parsed.data.required);
}
