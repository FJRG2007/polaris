"use server";

/**
 * What the Actions screens write besides acting on one run. Every repository is
 * one of the owner's own pools', whatever the form said.
 */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { setPin } from "@/lib/runners/workflow-pins";
import { dispatchForm } from "@/lib/runners/dispatch-form";
import { checkInputs } from "@/lib/runners/dispatch-inputs";
import { actOnRun } from "@/lib/runners/rerun";
import { mapLimit } from "@/lib/runners/map-limit";
import { BULK_ACTIONS, MAX_BULK } from "@/lib/runners/run-actions-list";
import { listCiRepos, type CiRepo } from "@/lib/runners/ci-repos";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { machinesRefuseForks } from "@/lib/runners/fork-safety";
import { forgetReads, getRun } from "@/lib/runners/actions-api";
import { forkAwaitingApproval, write, type WriteResult } from "@/lib/runners/run-extras";
import { canWrite, canWriteActions, findServedRepo } from "@/lib/runners/served-repos";

const repoName = z.string().max(140).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const pinSchema = z.object({ repo: repoName, workflow: id, pinned: z.boolean() });

/** A person's own pin: nothing is written to GitHub. */
export async function pinWorkflowAction(input: unknown): Promise<{ error?: true }> {
    const user = await requirePermission("system.manage");
    const parsed = pinSchema.safeParse(input);
    if (!parsed.success || !(await findServedRepo(user.id, parsed.data.repo))) return { error: true };
    await setPin(user.id, `${parsed.data.repo}#${parsed.data.workflow}`, parsed.data.pinned);
    return {};
}

type Answer = { error?: string };

interface Writable {
    error?: never;
    user: { id: string };
    repo: CiRepo;
    t: NamespaceTranslator<"runners">;
}

/** The signed-in person and their repository, ready to be written to, or the
 *  sentence saying why not. */
async function writable(
    key: string,
    permission: "actions" | "deployments" = "actions"
): Promise<Writable | { error: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runners");
    const repo = (await listCiRepos(user.id)).find((entry) => entry.key === key);
    if (!repo) return { error: t("errors.checkChoice") };
    const allowed = permission === "actions" ? await canWriteActions(repo.owner) : await canWrite(repo.owner, permission);
    if (!allowed) return { error: t(permission === "actions" ? "view.locked.permission" : "view.locked.deployments") };
    return { user, repo, t };
}

async function badChoice(): Promise<Answer> {
    await requirePermission("system.manage");
    return { error: (await getTranslations("runners"))("errors.checkChoice") };
}

function answered(result: WriteResult, t: NamespaceTranslator<"runners">): Answer {
    if (result === "done") return {};
    return { error: t(result === "refused" ? "view.manage.refused" : "errors.githubRefused") };
}

const artifactSchema = z.object({ repo: repoName, artifact: id });

export async function deleteArtifactAction(input: unknown): Promise<Answer> {
    const parsed = artifactSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, artifact } = parsed.data;
    const to = await writable(key);
    if (to.error !== undefined) return { error: to.error };
    const call = { method: "DELETE" as const, path: `/actions/artifacts/${artifact}` };
    return answered(await write(to.user.id, to.repo, call, { action: "runner.artifact.delete", metadata: { artifact } }), to.t);
}

const jobSchema = z.object({ repo: repoName, job: id, debug: z.boolean() });

export async function rerunJobAction(input: unknown): Promise<Answer> {
    const parsed = jobSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, job, debug } = parsed.data;
    const to = await writable(key);
    if (to.error !== undefined) return { error: to.error };
    const call = {
        method: "POST" as const,
        path: `/actions/jobs/${job}/rerun`,
        body: debug ? { enable_debug_logging: true } : undefined
    };
    const audit = { action: "runner.job.rerun", metadata: { job } };
    return answered(await write(to.user.id, to.repo, call, audit), to.t);
}

const bulkSchema = z.object({
    action: z.enum(BULK_ACTIONS),
    runs: z.array(z.object({ repo: repoName, run: id })).min(1).max(MAX_BULK)
});

export interface BulkResult {
    repo: string;
    run: number;
    /** Why it was not done, or nothing when it was. */
    error?: string;
}

/** One action on several runs, each answered for on its own. */
export async function bulkRunsAction(input: unknown): Promise<{ error?: string; results?: BulkResult[] }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runners");
    const parsed = bulkSchema.safeParse(input);
    if (!parsed.success) return { error: t("errors.checkChoice") };
    const mine = new Map((await listCiRepos(user.id)).map((entry) => [entry.key, entry]));
    const owners = [...new Set(parsed.data.runs.flatMap((item) => mine.get(item.repo)?.owner ?? []))];
    const allowed = new Map(await Promise.all(owners.map(async (owner) => [owner, await canWriteActions(owner)] as const)));
    // A few at a time: GitHub limits bursts of writes.
    const results = await mapLimit(parsed.data.runs, 3, async ({ repo: key, run }): Promise<BulkResult> => {
        const repo = mine.get(key);
        if (!repo) return { repo: key, run, error: t("view.locked.notCi") };
        if (!allowed.get(repo.owner)) return { repo: key, run, error: t("view.locked.permission") };
        const result = await actOnRun(user.id, repo, run, parsed.data.action);
        if (result === "done") return { repo: key, run };
        return { repo: key, run, error: t(result === "refused" ? "view.actions.refused" : "errors.githubRefused") };
    });
    return { results };
}

const enableSchema = z.object({ repo: repoName, workflow: id, enabled: z.boolean() });

export async function setWorkflowEnabledAction(input: unknown): Promise<Answer> {
    const parsed = enableSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, workflow, enabled } = parsed.data;
    const to = await writable(key);
    if (to.error !== undefined) return { error: to.error };
    const verb = enabled ? "enable" : "disable";
    const call = { method: "PUT" as const, path: `/actions/workflows/${workflow}/${verb}` };
    const audit = { action: `runner.workflow.${verb}`, metadata: { workflow } };
    return answered(await write(to.user.id, to.repo, call, audit), to.t);
}

const dispatchSchema = z.object({
    repo: repoName,
    workflow: id,
    ref: z.string().min(1).max(255),
    inputs: z.record(z.string().max(100), z.string().max(65_535))
});

/** Checked against the file at the branch, read again here. */
export async function dispatchWorkflowAction(input: unknown): Promise<Answer> {
    const parsed = dispatchSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, workflow, ref, inputs } = parsed.data;
    const to = await writable(key);
    if (to.error !== undefined) return { error: to.error };
    const form = (await dispatchForm(to.repo, workflow, ref)).data;
    if (!form?.inputs || Object.keys(checkInputs(form.inputs, inputs, form.environments)).length > 0) {
        return { error: to.t("errors.checkChoice") };
    }
    const sent = Object.fromEntries(
        form.inputs.flatMap((entry) => {
            const value = (Object.hasOwn(inputs, entry.name) ? inputs[entry.name]! : entry.fallback).trim();
            return value ? [[entry.name, value]] : [];
        })
    );
    const call = {
        method: "POST" as const,
        path: `/actions/workflows/${workflow}/dispatches`,
        body: { ref, inputs: sent }
    };
    const audit = { action: "runner.workflow.dispatch", metadata: { workflow, ref } };
    return answered(await write(to.user.id, to.repo, call, audit), to.t);
}

const cachesSchema = z.object({ repo: repoName, caches: z.array(id).min(1).max(100) });

export async function deleteCachesAction(input: unknown): Promise<Answer> {
    const parsed = cachesSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, caches } = parsed.data;
    const to = await writable(key);
    if (to.error !== undefined) return { error: to.error };
    const results = await mapLimit(caches, 3, (cache) =>
        write(
            to.user.id,
            to.repo,
            { method: "DELETE", path: `/actions/caches/${cache}` },
            { action: "runner.cache.delete", metadata: { cache } }
        )
    );
    const failed = results.filter((result) => result !== "done").length;
    return failed ? { error: to.t("view.caches.failed", { count: failed }) } : {};
}

const runSchema = z.object({ repo: repoName, run: id });

/** Let a first-time contributor's run start. The run is read again, and refused
 *  here when a machine of the operator's would accept the fork's jobs. */
export async function approveForkRunAction(input: unknown): Promise<Answer> {
    const parsed = runSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, run } = parsed.data;
    const to = await writable(key);
    if (to.error !== undefined) return { error: to.error };
    forgetReads(to.repo);
    const found = (await getRun(to.repo, run)).data;
    if (!found || !forkAwaitingApproval(to.repo, found)) return { error: to.t("view.manage.refused") };
    if (!(await machinesRefuseForks(to.repo.owner, to.repo.repo))) {
        return { error: to.t("view.approvals.forksAllowed") };
    }
    const call = { method: "POST" as const, path: `/actions/runs/${run}/approve` };
    return answered(await write(to.user.id, to.repo, call, { action: "runner.run.approve", metadata: { run } }), to.t);
}

const reviewSchema = runSchema.extend({
    environments: z.array(id).min(1).max(50),
    approve: z.boolean(),
    comment: z.string().trim().max(1000)
});

export async function reviewDeploymentAction(input: unknown): Promise<Answer> {
    const parsed = reviewSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, run, environments, approve, comment } = parsed.data;
    const to = await writable(key, "deployments");
    if (to.error !== undefined) return { error: to.error };
    const call = {
        method: "POST" as const,
        path: `/actions/runs/${run}/pending_deployments`,
        body: { environment_ids: environments, state: approve ? "approved" : "rejected", comment }
    };
    const audit = { action: `runner.deployment.${approve ? "approve" : "reject"}`, metadata: { run } };
    return answered(await write(to.user.id, to.repo, call, audit), to.t);
}
