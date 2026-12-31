/**
 * What a repository's reviews remember: each finding and what became of it, the
 * ones somebody dismissed and why, and what people said back.
 *
 * A reply is only ever kept as a suggestion. It becomes guidance a review reads
 * once somebody confirms its wording.
 *
 * Server-only. Every read and write is scoped to the owner of the repository.
 */

import { z } from "zod";
import { findings, guidance, type FindingRow, type GuidanceRow } from "@/lib/code-review/review-db";

export const githubRepoKey = (fullName: string): string => `github:${fullName.toLowerCase()}`;
export const gitlabRepoKey = (projectId: number): string => `gitlab:${projectId}`;

/** The most dismissals a review is told about, newest first. */
const TOLD_MAX = 300;
/** The most confirmed guidance a review reads. */
const GUIDANCE_READ_MAX = 40;
export const REASON_MAX = 500;
export const GUIDANCE_MAX = 800;
const REPLY_MAX = 2000;
export const MEMORY_PAGE = 20;

export const reportedFindingsSchema = z.object({
    pr: z.number().int().positive(),
    items: z
        .array(
            z.object({
                path: z.string().min(1).max(400),
                mark: z.string().regex(/^<!-- polaris:finding=[0-9a-f]{8} -->$/),
                title: z.string().max(300),
                severity: z.string().max(20).optional(),
                state: z.enum(["open", "fixed", "dismissed"])
            })
        )
        .max(300)
});

export type ReportedFindings = z.infer<typeof reportedFindingsSchema>;

/**
 * Keep what a review saw. A finding a person allowed again is not put back to
 * dismissed by the thumbs down still on it, and a stored reason stands.
 */
export async function recordFindings(
    ownerId: string,
    repoKey: string,
    report: ReportedFindings
): Promise<void> {
    if (report.items.length === 0) return;
    const prNumber = report.pr;
    const known = await findings().findMany({
        where: { ownerId, repoKey, prNumber },
        select: { path: true, mark: true, state: true, allowed: true, severity: true },
        take: 1000
    });
    const byKey = new Map(known.map((row) => [`${row.path}\n${row.mark}`, row]));
    for (const item of report.items) {
        const was = byKey.get(`${item.path}\n${item.mark}`);
        const state = item.state === "dismissed" && was?.allowed ? "open" : item.state;
        if (was && was.state === state && (was.severity || !item.severity)) continue;
        const closedAt = state === "open" ? null : new Date();
        await findings().upsert({
            where: {
                ownerId_repoKey_prNumber_path_mark: {
                    ownerId,
                    repoKey,
                    prNumber,
                    path: item.path,
                    mark: item.mark
                }
            },
            create: {
                ownerId,
                repoKey,
                prNumber,
                path: item.path,
                mark: item.mark,
                title: item.title,
                severity: item.severity ?? null,
                state,
                closedAt
            },
            update: {
                state,
                closedAt,
                ...(item.severity ? { severity: item.severity } : {})
            }
        });
    }
}

/** What a review is told: the findings not to raise again, and the ones allowed
 *  again although a thumbs down is still on them. Each as `path` and mark. */
export async function dismissalsFor(
    ownerId: string,
    repoKey: string
): Promise<{ dismissed: string[]; allowed: string[] }> {
    const rows = await findings().findMany({
        where: { ownerId, repoKey, OR: [{ state: "dismissed" }, { allowed: true }] },
        orderBy: { updatedAt: "desc" },
        select: { path: true, mark: true, state: true, allowed: true },
        take: TOLD_MAX
    });
    const key = (row: { path: string; mark: string }) => `${row.path}\n${row.mark}`;
    return {
        dismissed: rows.filter((row) => row.state === "dismissed").map(key),
        allowed: rows.filter((row) => row.allowed).map(key)
    };
}

/** The confirmed guidance as a review reads it, or empty. */
export async function guidanceInstructions(ownerId: string, repoKey: string): Promise<string> {
    const rows = await guidance().findMany({
        where: { ownerId, repoKey, state: "saved" },
        orderBy: { updatedAt: "desc" },
        select: { guidance: true },
        take: GUIDANCE_READ_MAX
    });
    const lines = rows.flatMap((row) => (row.guidance ? [`- ${row.guidance}`] : []));
    return lines.length === 0
        ? ""
        : `Guidance the people of this repository confirmed. Do not raise what it says is on purpose:\n${lines.join("\n")}`;
}

/** Told to a review so a reply is never written down as fact on its own. */
export const NO_SELF_NOTES =
    "Never write what a reply to a finding says into the repository notes: Polaris asks a person before it becomes guidance.";

/**
 * A person answered a finding. Kept as a suggestion, and as the reason of the
 * dismissal when the finding was dismissed without one.
 */
export async function recordReply(
    ownerId: string,
    repoKey: string,
    reply: {
        sourceId: string;
        prNumber: number;
        path: string;
        mark: string;
        title: string;
        body: string;
        author: string;
    }
): Promise<void> {
    const body = reply.body.trim().slice(0, REPLY_MAX);
    if (!body) return;
    await guidance().upsert({
        where: {
            ownerId_repoKey_sourceId: { ownerId, repoKey, sourceId: reply.sourceId }
        },
        create: {
            ownerId,
            repoKey,
            sourceId: reply.sourceId,
            prNumber: reply.prNumber,
            path: reply.path,
            title: reply.title,
            reply: body,
            author: reply.author.slice(0, 100)
        },
        update: {}
    });
    await findings().updateMany({
        where: {
            ownerId,
            repoKey,
            prNumber: reply.prNumber,
            path: reply.path,
            mark: reply.mark,
            state: "dismissed",
            reason: null
        },
        data: { reason: body.slice(0, REASON_MAX) }
    });
}

export interface MemoryPage {
    dismissed: FindingRow[];
    pending: GuidanceRow[];
    saved: GuidanceRow[];
    /** How many dismissals there are in all. */
    total: number;
}

export async function readReviewMemory(
    ownerId: string,
    repoKey: string,
    page = 1
): Promise<MemoryPage> {
    const where = { ownerId, repoKey, state: "dismissed" };
    const [dismissed, total, pending, saved] = await Promise.all([
        findings().findMany({
            where,
            orderBy: { updatedAt: "desc" },
            skip: (page - 1) * MEMORY_PAGE,
            take: MEMORY_PAGE
        }),
        findings().count({ where }),
        guidance().findMany({
            where: { ownerId, repoKey, state: "pending" },
            orderBy: { createdAt: "desc" },
            take: MEMORY_PAGE
        }),
        guidance().findMany({
            where: { ownerId, repoKey, state: "saved" },
            orderBy: { updatedAt: "desc" },
            take: GUIDANCE_READ_MAX
        })
    ]);
    return { dismissed, pending, saved, total };
}

export async function setDismissalReason(
    ownerId: string,
    id: string,
    reason: string
): Promise<boolean> {
    const { count } = await findings().updateMany({
        where: { id, ownerId, state: "dismissed" },
        data: { reason: reason.trim().slice(0, REASON_MAX) || null }
    });
    return count > 0;
}

/** Take a dismissal back: the finding may be raised again. */
export async function removeDismissal(ownerId: string, id: string): Promise<boolean> {
    const { count } = await findings().updateMany({
        where: { id, ownerId, state: "dismissed" },
        data: { state: "open", allowed: true, reason: null, closedAt: null }
    });
    return count > 0;
}

/** Confirm a suggestion (or reword saved guidance) with the words to keep. */
export async function saveGuidance(ownerId: string, id: string, text: string): Promise<boolean> {
    const words = text.replace(/\s+/g, " ").trim().slice(0, GUIDANCE_MAX);
    if (!words) return false;
    const { count } = await guidance().updateMany({
        where: { id, ownerId },
        data: { state: "saved", guidance: words }
    });
    return count > 0;
}

/** Set a suggestion aside, or remove saved guidance. The row stays, so the same
 *  reply is not suggested again. */
export async function ignoreGuidance(ownerId: string, id: string): Promise<boolean> {
    const { count } = await guidance().updateMany({
        where: { id, ownerId },
        data: { state: "ignored", guidance: null }
    });
    return count > 0;
}
