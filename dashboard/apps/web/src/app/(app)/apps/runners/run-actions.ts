"use server";

/**
 * Running again, canceling and deleting a run. Each writes to the operator's
 * repository, so the repository must be one of their own pools', whatever the
 * form said, and the GitHub App must be allowed to do it.
 */

import { z } from "zod";
import { actOnRun } from "@/lib/runners/rerun";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { listCiRepos } from "@/lib/runners/ci-repos";
import { RUN_ACTIONS } from "@/lib/runners/run-actions-list";
import { canWriteActions } from "@/lib/runners/served-repos";

const schema = z.object({
    repo: z.string().max(140).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/),
    run: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    action: z.enum(RUN_ACTIONS)
});

export async function runAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runners");
    const parsed = schema.safeParse(input);
    const repo = parsed.success
        ? (await listCiRepos(user.id)).find((entry) => entry.key === parsed.data.repo)
        : undefined;
    if (!parsed.success || !repo) return { error: t("errors.checkChoice") };
    if (!(await canWriteActions(repo.owner))) return { error: t("view.locked.permission") };
    const result = await actOnRun(user.id, repo, parsed.data.run, parsed.data.action);
    if (result === "done") return {};
    return { error: t(result === "refused" ? "view.actions.refused" : "errors.githubRefused") };
}
