/**
 * The pages of one repository, in the order they are listed. Each is its own
 * route under /polar/code-review/repositories/[repoId]; Overview is the bare one.
 * Pure, so the nav, the route and the tests agree on one list.
 */

export const REPO_SECTIONS = [
    "runs-on",
    "model",
    "permissions",
    "reviews",
    "review-content",
    "checks",
    "rules",
    "knowledge",
    "schedule",
    "security",
    "usage"
] as const;

export type RepoSection = (typeof REPO_SECTIONS)[number];

export function isRepoSection(value: string): value is RepoSection {
    return (REPO_SECTIONS as readonly string[]).includes(value);
}

/** One repository's page, by id and section (Overview when none). */
export function repoPath(repoId: string, section?: RepoSection): string {
    const base = `/polar/code-review/repositories/${repoId}`;
    return section ? `${base}/${section}` : base;
}
