/**
 * One comment per pull request that Polaris keeps up to date: found again by a
 * hidden mark at its start, and only among the App's own comments, so nobody
 * else's text is ever written over.
 *
 * Server-only.
 */

import { z } from "zod";
import * as github from "@/lib/github-service";

const commentsSchema = z.array(
    z.object({
        id: z.number(),
        body: z.string().nullish(),
        user: z.object({ login: z.string(), type: z.string() }).nullish()
    })
);

export interface MarkedComment {
    /** A call to the repository's REST API, already authenticated. */
    request: (path: string, init?: RequestInit) => Promise<Response>;
    /** The pull request. */
    number: number;
    mark: string;
    /** What goes under the mark. */
    text: string;
    /** Whether to post it where there is none yet. */
    create: boolean;
}

/** Edit the marked comment, or post it. Throws when GitHub refuses. */
export async function upsertMarkedComment(input: MarkedComment): Promise<void> {
    const { request, number, mark } = input;
    const handle = await github.githubAppHandle();
    const body = `${mark}\n${input.text}`;
    let existing: z.infer<typeof commentsSchema>[number] | undefined;
    for (let page = 1; page <= 10 && !existing; page++) {
        const listed = await request(`/issues/${number}/comments?per_page=100&page=${page}`);
        if (!listed.ok) throw new Error(`GitHub returned ${listed.status} reading the comments`);
        const batch = commentsSchema.parse(await listed.json());
        existing = batch.find(
            (row) =>
                row.user?.type === "Bot" &&
                (!handle || row.user.login.startsWith(handle)) &&
                row.body?.startsWith(mark)
        );
        if (batch.length < 100) break;
    }
    if (existing ? existing.body === body : !input.create) return;
    const response = await request(
        existing ? `/issues/comments/${existing.id}` : `/issues/${number}/comments`,
        { method: existing ? "PATCH" : "POST", body: JSON.stringify({ body }) }
    );
    if (!response.ok) throw new Error(`GitHub returned ${response.status} writing the comment`);
}
