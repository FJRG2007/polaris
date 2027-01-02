"use server";

/** A repository's rules: saving them, and whether GitHub requires the check. */

import { z } from "zod";
import { afterResponse } from "@/lib/after-response";
import { revalidatePath } from "next/cache";
import { codeReviewRefusal } from "../../access";
import { rulesSchema } from "@polaris/core";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { requirePermission } from "@/lib/session";
import { writeStoredRules } from "@/lib/rules/store";
import { getTranslations } from "@/lib/i18n/request";
import { githubCredentialsForUser } from "@/lib/github-access";
import { getAgentRepo } from "@/lib/agents/agent-repo-service";
import { enforceOpenPulls, requireRulesCheck, type RequiredState } from "@/lib/rules/enforce";

const githubRepoSchema = z.object({
    permissions: z.object({ admin: z.boolean(), push: z.boolean() }).optional()
});

/**
 * Whether one of this person's own GitHub accounts holds `level` on the
 * repository. The rules are published and enforced with the App's token, so
 * without this anybody who can see a repository could hold its pull requests
 * to rules, or change its branch protection, beyond what GitHub lets them do.
 */
async function holdsOnGithub(
    userId: string,
    fullName: string,
    level: "admin" | "push"
): Promise<boolean> {
    const [owner, name] = fullName.split("/");
    if (!owner || !name) return false;
    for (const credential of await githubCredentialsForUser(userId).catch(() => [])) {
        const response = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
            {
                headers: {
                    Authorization: `Bearer ${credential.token}`,
                    Accept: "application/vnd.github+json",
                    "User-Agent": "polaris",
                    "X-GitHub-Api-Version": "2022-11-28"
                },
                cache: "no-store",
                signal: AbortSignal.timeout(15_000)
            }
        ).catch(() => null);
        if (!response?.ok) continue;
        const repo = githubRepoSchema.safeParse(await response.json().catch(() => null));
        const permissions = repo.success ? repo.data.permissions : undefined;
        const held =
            level === "admin" ? permissions?.admin : permissions?.push || permissions?.admin;
        if (held) return true;
    }
    return false;
}

async function ownRepo(repoId: string) {
    const user = await requirePermission("agents.manage");
    if (user.viewingAs || (await codeReviewRefusal(user.id))) return null;
    const repo = await getAgentRepo(user.id, repoId, await polarShelfOrg(user));
    return repo ? { user, repo } : null;
}

export async function saveRepoRulesAction(input: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("agents");
    const parsed = z.object({ repoId: z.string().uuid(), rules: rulesSchema }).safeParse(input);
    if (!parsed.success) return { error: t("guardrails.errors.invalid") };
    const owned = await ownRepo(parsed.data.repoId);
    if (!owned) return { error: t("guardrails.errors.notFound") };
    const { user, repo } = owned;
    if (!(await holdsOnGithub(user.id, repo.repoFullName, "push")))
        return { error: t("guardrails.errors.notWriter") };
    await writeStoredRules(repo.id, parsed.data.rules);
    // Open pull requests are held to the new list without waiting for a push.
    afterResponse(() => enforceOpenPulls(repo.repoFullName));
    revalidatePath(`/polar/code-review/repositories/${repo.id}/rules`);
    return {};
}

/** With `required` absent, only asks. */
export async function rulesRequirementAction(input: unknown): Promise<RequiredState> {
    const t = await getTranslations("agents");
    const parsed = z
        .object({ repoId: z.string().uuid(), required: z.boolean().optional() })
        .safeParse(input);
    if (!parsed.success) return { error: t("guardrails.errors.invalid") };
    const owned = await ownRepo(parsed.data.repoId);
    if (!owned) return { error: t("guardrails.errors.notFound") };
    const { user, repo } = owned;
    // Asking is open to whoever can see the settings; changing GitHub's branch
    // rules is for somebody GitHub itself lets do it.
    const changing = parsed.data.required !== undefined;
    if (changing && !(await holdsOnGithub(user.id, repo.repoFullName, "admin")))
        return { error: t("guardrails.errors.notAdmin") };
    return requireRulesCheck(repo.repoFullName, parsed.data.required);
}
