"use server";

/**
 * Code review's health and security analysis actions: put the App's webhook
 * address right, resume paused runs, and choose how often a repository is
 * analyzed for security problems.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { codeReviewRefusal } from "./access";
import { requireUser, requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { publicAppUrl } from "@/lib/domain-service";
import { githubWebhookUrl, setAppWebhookUrl } from "@/lib/github-service";
import { resumeAgentRuns } from "@/lib/agents/agent-pause";
import { getAgentRepo } from "@/lib/agents/agent-repo-service";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { CODE_REVIEW_PATH } from "@/lib/code-review/preferences";
import { SECURITY_CADENCES } from "@/lib/code-review/security-cadence";
import { setSecurityChoice } from "@/lib/code-review/security-analysis";

async function say(key: string): Promise<string> {
    const t = await getTranslations("polar");
    return t(`codeReview.errors.${key}` as Parameters<typeof t>[0]);
}

/** Point the GitHub App's webhook at this instance. Administrators only. */
export async function fixWebhookAddressAction(): Promise<{ error?: string }> {
    const user = await requireUser();
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    if (!user.isAdmin) return { error: await say("adminOnly") };
    const base = await publicAppUrl().catch(() => null);
    if (!base || !(await setAppWebhookUrl(githubWebhookUrl(base))))
        return { error: await say("webhookFailed") };
    revalidatePath(CODE_REVIEW_PATH);
    return {};
}

/** Let the paused runs start again. */
export async function resumeReviewRunsAction(): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    await resumeAgentRuns(user.id);
    revalidatePath(CODE_REVIEW_PATH);
    return {};
}

const securitySchema = z
    .object({ repoId: z.string().uuid(), choice: z.enum(["off", ...SECURITY_CADENCES]) })
    .strict();

/** Choose how often one repository is analyzed for security problems. */
export async function setSecurityAnalysisAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = securitySchema.safeParse(input);
    if (!parsed.success) return { error: await say("checkRequest") };
    const repo = await getAgentRepo(user.id, parsed.data.repoId, await polarShelfOrg(user));
    if (!repo) return { error: await say("checkRequest") };
    const done = await setSecurityChoice(repo.id, user.id, parsed.data.choice);
    if ("error" in done)
        return { error: await say(done.error === "tooMany" ? "tooManySchedules" : "checkRequest") };
    revalidatePath(CODE_REVIEW_PATH);
    return {};
}
