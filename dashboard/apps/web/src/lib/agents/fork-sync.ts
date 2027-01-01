/**
 * A fork brought level with the repository it was forked from, on GitHub and
 * with the person's own sign-in. GitHub refuses when the two have diverged, so
 * nothing of theirs is overwritten. Server-only.
 *
 * REST: docs.github.com/en/rest/branches/branches#sync-a-fork-branch-with-the-upstream-repository
 */

import { z } from "zod";

const API = "https://api.github.com";

export interface ForkFacts {
    /** "owner/name" it was forked from. */
    readonly parent: string;
    /** The branch that would be brought level. */
    readonly branch: string;
}

const repoSchema = z.object({
    fork: z.boolean(),
    default_branch: z.string().min(1),
    parent: z.object({ full_name: z.string() }).nullish()
});

const request = (token: string, url: string, sent?: object): Promise<Response> =>
    fetch(url, {
        method: sent ? "POST" : "GET",
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(sent ? { "Content-Type": "application/json" } : {})
        },
        ...(sent ? { body: JSON.stringify(sent) } : {}),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000)
    });

const root = (owner: string, repo: string): string =>
    `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

/** Null when the repository is no fork; throws when GitHub would not say. */
export async function readFork(
    owner: string,
    repo: string,
    token: string
): Promise<ForkFacts | null> {
    const res = await request(token, root(owner, repo));
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const read = repoSchema.parse(await res.json());
    return read.fork && read.parent
        ? { parent: read.parent.full_name, branch: read.default_branch }
        : null;
}

export async function syncFork(
    owner: string,
    repo: string,
    branch: string,
    token: string
): Promise<{ ok: true } | { ok: false; message: string }> {
    const res = await request(token, `${root(owner, repo)}/merge-upstream`, { branch });
    if (res.ok) return { ok: true };
    const said = z.object({ message: z.string() }).safeParse(await res.json().catch(() => null));
    return { ok: false, message: said.success ? said.data.message.slice(0, 300) : "" };
}
