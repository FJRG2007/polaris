"use server";

/**
 * What the repository picker in Deploy reads: the repositories the person asking
 * reaches on GitHub, GitLab, Gitea and Forgejo, and what one of them says about
 * how to build it. Always their own accounts, never the instance's.
 */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import type { PickerRepo } from "@/components/repo-picker";
import { forgeRepoList, forgeRepoSearch } from "@/lib/forges/access";
import { repoAt, repoReaderFor } from "@/lib/deploy/repository-access";
import { inspectRepo, type RepoInspection } from "@/lib/github-service";
import { pickerRepoList, pickerRepoSearch } from "@/lib/github-repo-picker";

export async function repositoriesAction(): Promise<{ connected: boolean; repos: PickerRepo[] }> {
    const user = await requirePermission("deploy.manage");
    const [github, forges] = await Promise.all([pickerRepoList(user.id), forgeRepoList(user.id)]);
    return {
        connected: github.connected || forges.connected,
        repos: [...github.repos, ...forges.repos]
    };
}

const termSchema = z.string().trim().min(2).max(200);

/** Called as somebody types, so a search nobody will answer is an empty list. */
export async function searchRepositoriesAction(
    query: unknown,
    owner?: string
): Promise<{ repos: PickerRepo[] }> {
    const user = await requirePermission("deploy.manage");
    const term = termSchema.safeParse(query);
    if (!term.success) return { repos: [] };
    const [github, forges] = await Promise.all([
        pickerRepoSearch(user.id, term.data, { owner }),
        forgeRepoSearch(user.id, term.data)
    ]);
    return { repos: [...forges, ...github] };
}

const inspectSchema = z.object({
    url: z.string().trim().url().max(500),
    /** Absent for a pasted address, whose default branch is looked up. */
    branch: z.string().trim().min(1).max(255).optional()
});

/**
 * How to build a repository: its Dockerfile, framework and own deploy files.
 * `repo` comes back for an address that was pasted, when its server could be
 * asked about it. Null when nothing can be read before it is cloned.
 */
export async function inspectRepositoryAction(
    input: unknown
): Promise<{ inspection: RepoInspection; repo: PickerRepo | null } | null> {
    const user = await requirePermission("deploy.manage");
    const parsed = inspectSchema.safeParse(input);
    if (!parsed.success) return null;
    try {
        const { url, branch } = parsed.data;
        const repo = branch ? null : await repoAt(user.id, url);
        const at = branch ?? repo?.defaultBranch;
        const reader = at ? await repoReaderFor(user.id, repo?.url ?? url, at) : null;
        return reader ? { inspection: await inspectRepo(reader), repo } : null;
    } catch {
        return null;
    }
}
