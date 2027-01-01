/**
 * A reply under one of the reviewer's findings on GitHub, kept as a suggestion
 * of repository guidance. Only from somebody who can write to the repository:
 * what reviews are told is not a stranger's to propose.
 *
 * Server-only.
 */

import { z } from "zod";
import { githubAppInstallationToken } from "@/lib/github-service";
import { githubRepoKey, recordReply } from "@/lib/code-review/review-memory";

const TIMEOUT_MS = 10_000;

const replySchema = z.object({
    comment: z.object({
        id: z.number().int().positive(),
        in_reply_to_id: z.number().int().positive(),
        body: z.string(),
        path: z.string(),
        author_association: z.string().default("NONE"),
        user: z.object({ login: z.string(), type: z.string().default("User") })
    }),
    pull_request: z.object({ number: z.number().int().positive() })
});

const parentSchema = z.object({
    body: z.string().default(""),
    user: z.object({ type: z.string().default("User") })
});

/** Who GitHub says may write here; anybody else's reply is not kept. */
const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const MARK = /<!-- polaris:finding=[0-9a-f]{8} -->/;

/** The finding's title as the comment shows it: its first bold line. */
export function findingTitle(body: string): string {
    return (/\*\*(.+?)\*\*/.exec(body)?.[1] ?? "").slice(0, 300);
}

export async function captureReply(
    repo: { ownerId: string; repoFullName: string },
    payload: unknown
): Promise<void> {
    const parsed = replySchema.safeParse(payload);
    if (!parsed.success) return;
    const { comment, pull_request } = parsed.data;
    if (comment.user.type === "Bot" || !WRITERS.has(comment.author_association)) return;
    const [owner, name] = repo.repoFullName.split("/");
    if (!owner || !name) return;
    const token = await githubAppInstallationToken(owner, {
        repositories: [name],
        permissions: { pull_requests: "read" }
    });
    if (!token) return;
    const response = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/comments/${comment.in_reply_to_id}`,
        {
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: "application/vnd.github+json",
                "User-Agent": "polaris",
                "X-GitHub-Api-Version": "2022-11-28"
            },
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        }
    );
    if (!response.ok) return;
    const parent = parentSchema.safeParse(await response.json());
    // Only a mark under a comment an app wrote is ours.
    if (!parent.success || parent.data.user.type !== "Bot") return;
    const mark = MARK.exec(parent.data.body)?.[0];
    if (!mark) return;
    await recordReply(repo.ownerId, githubRepoKey(repo.repoFullName), {
        sourceId: `github:${comment.id}`,
        prNumber: pull_request.number,
        path: comment.path,
        mark,
        title: findingTitle(parent.data.body),
        body: comment.body,
        author: comment.user.login
    });
}
