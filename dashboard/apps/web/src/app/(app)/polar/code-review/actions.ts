"use server";

/**
 * The Code review page's actions: one page of repositories, a repository's
 * review switch, and a person's own review defaults.
 *
 * Every input is read through the same schemas the page validates with, and
 * the session is re-resolved on each call, so nothing here acts for anybody
 * but the person asking.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { codeReviewRefusal } from "./access";
import { requirePermission } from "@/lib/session";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { getTranslations } from "@/lib/i18n/request";
import { AUTOMATIC_REPO_MODEL } from "@/lib/agents/repo-model";
import { syncRepoWorkflow } from "@/lib/agents/agent-workflow";
import { enableRepoAction } from "@/app/(app)/automations/code-review/actions";
import { GitlabReviewError, setGitlabReview } from "@/lib/code-review/gitlab-review";
import { defaultConfigFor, setAgentRepoEnabled } from "@/lib/agents/agent-repo-service";
import { ownReviewDefaults, saveOwnReviewDefaults } from "@/lib/agents/agent-defaults-service";
import { connectedReposPage, type ConnectedPage } from "@/lib/code-review/connected-repos";
import { CODE_REVIEW_PATH, readCodeReviewPreferences } from "@/lib/code-review/preferences";
import {
    forgetGithubList,
    listCodeReviewRepos,
    type CodeReviewRepoPage
} from "@/lib/code-review/repo-listing";

async function say(key: string): Promise<string> {
    const t = await getTranslations("polar");
    return t(`codeReview.errors.${key}` as Parameters<typeof t>[0]);
}

/** One page of a provider's repositories. */
export async function listCodeReviewReposAction(
    input: unknown
): Promise<CodeReviewRepoPage & { error?: string }> {
    const user = await requirePermission("agents.read");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { connected: true, repos: [], next: null, error: refused };
    const parsed = core.codeReviewRepoQuerySchema.safeParse(input);
    if (!parsed.success)
        return { connected: true, repos: [], next: null, error: await say("checkRequest") };
    try {
        return await listCodeReviewRepos(user.id, parsed.data);
    } catch {
        return { connected: true, repos: [], next: null, error: await say("listFailed") };
    }
}

/**
 * Store the person's own defaults. Only the fields the page shows are
 * written; a save that changes nothing is not made at all.
 */
export async function saveCodeReviewPreferencesAction(
    input: unknown
): Promise<{ error?: string; saved?: core.CodeReviewPreferences }> {
    const user = await requirePermission("agents.manage");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = core.codeReviewPreferencesSchema.safeParse(input);
    if (!parsed.success) return { error: await say("checkSettings") };
    const current = await readCodeReviewPreferences(user.id);
    if (core.samePreferences(current.own, parsed.data)) return { saved: current.own };
    const defaults = await ownReviewDefaults(user.id);
    try {
        await saveOwnReviewDefaults(user.id, {
            // The deployment's answer is left to it while the person agrees
            // with it; a choice that differs is theirs and is stored.
            pullRequests:
                defaults.pullRequests === null &&
                parsed.data.autoReview === current.inherited.autoReview
                    ? null
                    : parsed.data.autoReview,
            review: core.withCodeReviewPreferences(defaults.review, parsed.data)
        });
    } catch {
        return { error: await say("saveFailed") };
    }
    revalidatePath(CODE_REVIEW_PATH);
    revalidatePath("/automations/code-review/settings");
    return { saved: parsed.data };
}

const connectedQuerySchema = z.object({ query: z.string().max(120) }).strict();

/** A page of the repositories code review is connected to, for the home table. */
export async function listConnectedReposAction(
    cursor: string | null,
    params: unknown,
    limit?: number
): Promise<ConnectedPage | { error: string }> {
    const user = await requirePermission("agents.read");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = connectedQuerySchema.safeParse(params);
    if (!parsed.success || (cursor !== null && (typeof cursor !== "string" || cursor.length > 300)))
        return { error: await say("checkRequest") };
    try {
        return await connectedReposPage(user.id, await polarShelfOrg(user), {
            query: parsed.data.query,
            cursor,
            limit: typeof limit === "number" ? limit : undefined
        });
    } catch {
        return { error: await say("listFailed") };
    }
}

/** Turn automatic review on or off for one repository. */
export async function setCodeReviewRepoAction(
    input: unknown
): Promise<{ error?: string; on?: boolean; repoId?: string }> {
    const user = await requirePermission("agents.manage");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = core.codeReviewRepoToggleSchema.safeParse(input);
    if (!parsed.success) return { error: await say("checkRequest") };
    const { provider, fullName, projectId, isPrivate, enabled } = parsed.data;

    if (provider === "gitlab") {
        try {
            await setGitlabReview(user.id, { projectId: projectId!, enabled });
        } catch (error) {
            return {
                error: await say(error instanceof GitlabReviewError ? error.reason : "saveFailed")
            };
        }
        revalidatePath(CODE_REVIEW_PATH);
        return { on: enabled };
    }

    const org = await polarShelfOrg(user);
    const existing = await prisma.agentRepo.findUnique({
        where: { ownerId_repoFullName: { ownerId: user.id, repoFullName: fullName } },
        select: {
            id: true,
            enabled: true,
            pullRequests: true,
            execution: true,
            poolId: true,
            repoFullName: true
        }
    });

    if (!existing) {
        // Nothing to turn off on a repository the bot is not on.
        if (!enabled) return { on: false };
        // Added with everything the tiers above already decide, and its own
        // review switch on - the same as the add dialog with its defaults kept.
        // The model is whatever the tiers above decided, else Automatic: connecting
        // a repository asks nothing, and a key connected later is used from then on.
        const { advice: _advice, ...config } = await defaultConfigFor(
            user.id,
            fullName,
            isPrivate,
            AUTOMATIC_REPO_MODEL
        );
        const result = await enableRepoAction({
            repoFullName: fullName,
            installationId: fullName.split("/")[0] ?? "",
            isPrivate,
            config: { ...config, pullRequests: true }
        });
        if (result.error) return { error: result.error };
        forgetGithubList(user.id);
        revalidatePath(CODE_REVIEW_PATH);
        // So the screen can open the pages of the repository it just connected.
        const added = await prisma.agentRepo.findUnique({
            where: { ownerId_repoFullName: { ownerId: user.id, repoFullName: fullName } },
            select: { id: true }
        });
        return { on: true, ...(added ? { repoId: added.id } : {}) };
    }

    await prisma.agentRepo.update({ where: { id: existing.id }, data: { pullRequests: enabled } });
    // Turning review on for a repository the bot was switched off on switches it
    // back on, with its workflow; turning review off leaves the bot answering
    // mentions as before.
    if (enabled && !existing.enabled) {
        await setAgentRepoEnabled(user.id, existing.id, true, org);
        await syncRepoWorkflow({
            repoId: existing.id,
            repoFullName: existing.repoFullName,
            execution: existing.execution as core.AgentExecution,
            poolId: existing.poolId,
            enabled: true
        });
    }
    revalidatePath(CODE_REVIEW_PATH);
    return { on: enabled };
}
