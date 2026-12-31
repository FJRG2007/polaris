/**
 * The accounts and organizations a repository picker can be narrowed to, and
 * the repositories it remembers having been picked. Pure, so the picker, the
 * search and the tests agree on what an owner is.
 */

/** The smallest a repository has to be to be picked and remembered. */
interface Named {
    fullName: string;
    /** Its address when it is not on GitHub. */
    url?: string;
}

/** Where a repository is cloned from, which is also what tells two apart: the
 *  same `team/app` can be on GitHub and on somebody's own GitLab. */
export function repoAddress(repo: Named): string {
    return repo.url ?? `https://github.com/${repo.fullName}`;
}

/** The most repositories a picker remembers picking. */
export const RECENT_MAX = 5;

/** Who owns a repository: the account, organization or top-level group in front of its first slash. */
export function ownerOf(fullName: string): string {
    const slash = fullName.indexOf("/");
    return slash === -1 ? fullName : fullName.slice(0, slash);
}

export interface PickerAccount {
    owner: string;
    count: number;
}

/** Every owner among the repositories, the one with the most first. */
export function accountsOf(repos: readonly Named[]): PickerAccount[] {
    const counts = new Map<string, number>();
    for (const repo of repos) counts.set(ownerOf(repo.fullName), (counts.get(ownerOf(repo.fullName)) ?? 0) + 1);
    return [...counts]
        .map(([owner, count]) => ({ owner, count }))
        .sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner));
}

/** The repositories of one owner, or all of them when none is chosen. */
export function inAccount<T extends Named>(repos: readonly T[], owner: string | null): T[] {
    return owner === null ? [...repos] : repos.filter((repo) => ownerOf(repo.fullName).toLowerCase() === owner.toLowerCase());
}

/** The remembered list with this repository first, once, and no longer than `RECENT_MAX`. */
export function withRecent<T extends Named>(recent: readonly T[], repo: T): T[] {
    return [repo, ...recent.filter((entry) => repoAddress(entry) !== repoAddress(repo))].slice(0, RECENT_MAX);
}

/** A GitHub account or organization name, the only shape a search may be narrowed to. */
export const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98})$/;
