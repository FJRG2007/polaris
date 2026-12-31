"use server";

/**
 * What a repository's reviews remember, read and changed by its owner. Every
 * call resolves the repository as this person's before anything else.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { codeReviewRefusal } from "./access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { getTranslations } from "@/lib/i18n/request";
import * as memory from "@/lib/code-review/review-memory";
import { getAgentRepo } from "@/lib/agents/agent-repo-service";
import { requirePermission, type SessionUser } from "@/lib/session";

const targetSchema = z.union([
    z.object({ repoId: z.string().uuid() }),
    z.object({ projectId: z.number().int().positive() })
]);

async function refused(): Promise<{ error: string }> {
    const t = await getTranslations("polar");
    return { error: t("codeReview.memory.errors.failed") };
}

/** The repository's key, or null when it is not this person's to read. */
async function keyOf(user: SessionUser, target: z.infer<typeof targetSchema>) {
    if (await codeReviewRefusal(user.id)) return null;
    if ("repoId" in target) {
        const repo = await getAgentRepo(user.id, target.repoId, await polarShelfOrg(user));
        return repo ? memory.githubRepoKey(repo.repoFullName) : null;
    }
    const project = await prisma.gitlabReviewRepo.findFirst({
        where: { ownerId: user.id, projectId: target.projectId },
        select: { projectId: true }
    });
    return project ? memory.gitlabRepoKey(project.projectId) : null;
}

export interface MemoryView {
    dismissed: Array<{
        id: string;
        path: string;
        title: string;
        prNumber: number;
        reason: string;
    }>;
    suggestions: Array<{
        id: string;
        path: string;
        title: string;
        prNumber: number;
        reply: string;
        author: string;
    }>;
    saved: Array<{ id: string; text: string }>;
    page: number;
    pages: number;
}

export async function readReviewMemoryAction(
    input: unknown
): Promise<{ memory: MemoryView } | { error: string }> {
    const user = await requirePermission("agents.read");
    const parsed = z
        .object({ target: targetSchema, page: z.number().int().min(1).max(1000).default(1) })
        .safeParse(input);
    if (!parsed.success) return refused();
    const repoKey = await keyOf(user, parsed.data.target);
    if (!repoKey) return refused();
    const read = await memory.readReviewMemory(user.id, repoKey, parsed.data.page);
    return {
        memory: {
            dismissed: read.dismissed.map((row) => ({
                id: row.id,
                path: row.path,
                title: row.title,
                prNumber: row.prNumber,
                reason: row.reason ?? ""
            })),
            suggestions: read.pending.map((row) => ({
                id: row.id,
                path: row.path,
                title: row.title,
                prNumber: row.prNumber,
                reply: row.reply,
                author: row.author
            })),
            saved: read.saved.map((row) => ({ id: row.id, text: row.guidance ?? "" })),
            page: parsed.data.page,
            pages: Math.max(1, Math.ceil(read.total / memory.MEMORY_PAGE))
        }
    };
}

const changeSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("reason"),
        id: z.string().uuid(),
        text: z.string().max(memory.REASON_MAX)
    }),
    z.object({ kind: z.literal("restore"), id: z.string().uuid() }),
    z.object({
        kind: z.literal("save"),
        id: z.string().uuid(),
        text: z.string().trim().min(1).max(memory.GUIDANCE_MAX)
    }),
    z.object({ kind: z.literal("ignore"), id: z.string().uuid() })
]);

export async function changeReviewMemoryAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = changeSchema.safeParse(input);
    if (!parsed.success || user.viewingAs || (await codeReviewRefusal(user.id))) return refused();
    const change = parsed.data;
    // Each write is scoped to the rows this person owns.
    const done =
        change.kind === "reason"
            ? await memory.setDismissalReason(user.id, change.id, change.text)
            : change.kind === "restore"
              ? await memory.removeDismissal(user.id, change.id)
              : change.kind === "save"
                ? await memory.saveGuidance(user.id, change.id, change.text)
                : await memory.ignoreGuidance(user.id, change.id);
    return done ? {} : refused();
}
