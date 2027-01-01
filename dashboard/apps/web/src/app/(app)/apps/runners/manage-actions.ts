"use server";

/**
 * What the Actions screens write besides acting on one run. Every repository is
 * one of the owner's own pools', whatever the form said.
 */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { setPin } from "@/lib/runners/workflow-pins";
import { listCiRepos } from "@/lib/runners/ci-repos";
import { getTranslations } from "@/lib/i18n/request";
import { write, type WriteResult } from "@/lib/runners/run-extras";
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

/** The signed-in person and their repository, ready to be written to, or the
 *  sentence saying why not. */
async function writable(key: string, permission: "actions" | "deployments" = "actions") {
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

function answered(result: WriteResult, t: Awaited<ReturnType<typeof getTranslations<"runners">>>): Answer {
    if (result === "done") return {};
    return { error: t(result === "refused" ? "view.manage.refused" : "errors.githubRefused") };
}

const artifactSchema = z.object({ repo: repoName, artifact: id });

export async function deleteArtifactAction(input: unknown): Promise<Answer> {
    const parsed = artifactSchema.safeParse(input);
    if (!parsed.success) return badChoice();
    const { repo: key, artifact } = parsed.data;
    const to = await writable(key);
    if ("error" in to) return { error: to.error };
    const call = { method: "DELETE" as const, path: `/actions/artifacts/${artifact}` };
    return answered(await write(to.user.id, to.repo, call, { action: "runner.artifact.delete", metadata: { artifact } }), to.t);
}
