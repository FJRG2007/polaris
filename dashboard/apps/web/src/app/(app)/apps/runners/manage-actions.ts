"use server";

/**
 * What the Actions screens write besides acting on one run. Every repository is
 * one of the owner's own pools', whatever the form said.
 */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { setPin } from "@/lib/runners/workflow-pins";
import { findServedRepo } from "@/lib/runners/served-repos";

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
