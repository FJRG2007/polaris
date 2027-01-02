"use server";

/**
 * Choosing where a repository's CI runs, and opening the pull request that makes
 * its workflows follow the choice. Both write to the operator's repository, so
 * the repository must be one of their own pools', whatever the form said.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { CI_MODES, ciWorkflowFileSchema } from "@polaris/core";
import {
    forgetLease,
    leased,
    listCiRepos,
    listWorkflows,
    openAdoption,
    openPickUpdate,
    readCiChoice,
    writeCiChoice,
    type CiRepo
} from "@/lib/runners/ci-repos";
import { ciReads, setupReads } from "@/lib/runners/screen-cache";

const keySchema = z.string().max(140).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);

const modeSchema = z.object({
    repo: keySchema,
    mode: z.enum(CI_MODES).nullable(),
    workflow: ciWorkflowFileSchema.optional()
});

const adoptSchema = z.object({
    repo: keySchema,
    workflows: z
        .array(z.object({ file: ciWorkflowFileSchema, jobs: z.array(z.string().max(100)).max(100) }))
        .min(1)
        .max(30)
});

async function ownRepo(ownerId: string, key: string): Promise<CiRepo | null> {
    return (await listCiRepos(ownerId)).find((repo) => repo.key === key) ?? null;
}

export async function setCiModeAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runners");
    const parsed = modeSchema.safeParse(input);
    const repo = parsed.success ? await ownRepo(user.id, parsed.data.repo) : null;
    if (!parsed.success || !repo) return { error: t("errors.checkChoice") };

    const { choice, denied } = await readCiChoice(repo);
    if (denied) return { error: t("ci.needsVariables") };
    const { mode, workflow } = parsed.data;
    const workflows = { ...(choice?.workflows ?? {}) };
    // Null on a workflow drops its own choice, so it follows the repository's.
    if (workflow && mode) workflows[workflow] = mode;
    else if (workflow) delete workflows[workflow];
    const next = {
        label: repo.label,
        mode: workflow ? (choice?.mode ?? "github") : (mode ?? "github"),
        workflows,
        until: 0,
        degraded: false,
        free: 0,
        waiting: 0
    };
    if (!(await writeCiChoice(repo, leased(next, repo, Date.now())))) return { error: t("ci.needsVariables") };
    forgetLease(repo.key);
    ciReads.forget(repo.key);
    setupReads.forget(user.id);
    await recordAudit({
        actorId: user.id,
        action: "runner.ci.mode",
        targetType: "repository",
        targetId: repo.key,
        metadata: { mode, workflow: workflow ?? null }
    });
    revalidatePath("/apps/runners", "layout");
    return {};
}

export interface AdoptionPreview {
    readonly file: string;
    readonly text: string;
    readonly eligible: readonly string[];
    readonly skipped: ReadonlyArray<{ job: string; reason: string }>;
    readonly adopted: boolean;
}

export async function previewAdoptionAction(input: unknown): Promise<{ workflows?: AdoptionPreview[]; error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runners");
    const parsed = keySchema.safeParse(input);
    const repo = parsed.success ? await ownRepo(user.id, parsed.data) : null;
    if (!repo) return { error: t("errors.checkChoice") };
    const workflows = await listWorkflows(repo);
    if (!workflows) return { error: t("ci.unreadable") };
    return {
        workflows: workflows.map(({ file, text, plan }) => ({
            file,
            text,
            eligible: plan.eligible,
            skipped: plan.skipped,
            adopted: plan.adopted
        }))
    };
}

export async function openAdoptionAction(input: unknown): Promise<{ url?: string; error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runners");
    const parsed = adoptSchema.safeParse(input);
    const repo = parsed.success ? await ownRepo(user.id, parsed.data.repo) : null;
    if (!parsed.success || !repo) return { error: t("errors.checkChoice") };
    const result = await openAdoption(repo, parsed.data.workflows, {
        title: "👷 ci: let Polaris choose where jobs run",
        // i18n-ignore written into a pull request on the operator's repository
        body: "Adds `.github/actions/polaris-runner` and a `polaris-pick` job, so the jobs below can run on this repository's Polaris runners. Choose the mode in Polaris under Apps > Runners. Pull requests from forks always stay on GitHub's machines."
    });
    if ("error" in result) {
        return { error: t(result.error === "permission" ? "ci.needsWorkflows" : result.error === "nothing" ? "ci.nothingToMove" : "ci.githubFailed") };
    }
    await recordAudit({
        actorId: user.id,
        action: "runner.ci.adopt",
        targetType: "repository",
        targetId: repo.key,
        metadata: { files: parsed.data.workflows.map((entry) => entry.file) }
    });
    return { url: result.url };
}

export async function updatePickAction(input: unknown): Promise<{ url?: string; error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runners");
    const parsed = keySchema.safeParse(input);
    const repo = parsed.success ? await ownRepo(user.id, parsed.data) : null;
    if (!repo) return { error: t("errors.checkChoice") };
    const result = await openPickUpdate(repo, {
        title: "👷 ci: update the Polaris runner files",
        // i18n-ignore written into a pull request on the operator's repository
        body: "Updates what Polaris added to this repository. The `polaris-pick` job can then run on your own runners while the repository prefers them. Pull requests from forks always stay on GitHub's machines."
    });
    if ("error" in result) {
        return { error: t(result.error === "permission" ? "ci.needsWorkflows" : result.error === "nothing" ? "ci.nothingToMove" : "ci.githubFailed") };
    }
    await recordAudit({ actorId: user.id, action: "runner.ci.update", targetType: "repository", targetId: repo.key });
    return { url: result.url };
}
