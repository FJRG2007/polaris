/**
 * Which GitHub App installation a token is minted from, and what it may reach.
 *
 * Pure, so the two rules that keep an agent's credential small can be asserted
 * without GitHub: an owner nobody installed the App on gets no token at all -
 * never the first installation's, which belongs to somebody else - and a token
 * for an agent names the one repository and the one permission it needs.
 */

export interface InstallationRow {
    readonly id: number;
    readonly login: string;
}

export interface InstallationScope {
    /** Repository names without the owner, as GitHub's access_tokens call takes them. */
    readonly repositories: readonly string[];
    readonly permissions: Readonly<Record<string, "read" | "write">>;
}

/** The installation on `owner`, or null. Never a fallback to another account's. */
export function installationFor<T extends InstallationRow>(
    installs: readonly T[],
    owner: string
): T | null {
    const wanted = owner.trim().toLowerCase();
    if (!wanted) return null;
    return installs.find((row) => row.login.toLowerCase() === wanted) ?? null;
}

/** The body of the access_tokens call: nothing for an instance-wide token, the
 *  repositories and permissions for a scoped one. */
export function installationTokenBody(scope?: InstallationScope): string | undefined {
    if (!scope) return undefined;
    return JSON.stringify({
        repositories: [...scope.repositories],
        permissions: { ...scope.permissions }
    });
}

/** `owner/name` split for a scope, or null when it is not one repository. */
export function repositoryScope(
    fullName: string,
    permissions: InstallationScope["permissions"]
): { owner: string; scope: InstallationScope } | null {
    const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(fullName.trim());
    if (!match) return null;
    return { owner: match[1]!, scope: { repositories: [match[2]!], permissions } };
}

/** What an agent's git needs, and nothing it does not: clone, fetch, push. */
export const AGENT_GIT_PERMISSIONS = { contents: "write" } as const;
/** What a session's `gh` is minted: its repository's contents, issues and pull
 *  requests, and its CI read-only - still that one repository, for an hour. */
export const AGENT_GH_PERMISSIONS = {
    contents: "write",
    issues: "write",
    pull_requests: "write",
    actions: "read",
    checks: "read"
} as const;
/** What a review or task run is minted: a session's, plus the run-status check
 *  it posts on the pull request and the workflow files a fix may touch - still
 *  that one repository. Never administration, secrets or another repository. */
export const AGENT_RUN_PERMISSIONS = {
    ...AGENT_GH_PERMISSIONS,
    checks: "write",
    workflows: "write"
} as const;
/** What a clone needs. */
export const CLONE_PERMISSIONS = { contents: "read" } as const;

const LEVEL = { read: 1, write: 2 } as const;

/** What a run may be minted on a repository with this push policy: a read-only
 *  one gets nothing that can change its contents. */
export function runPermissions(push: string): InstallationScope["permissions"] {
    if (push !== "disabled") return AGENT_RUN_PERMISSIONS;
    const { workflows: _workflows, ...rest } = AGENT_RUN_PERMISSIONS;
    return { ...rest, contents: "read" };
}

/** The permissions in both, each at the lower of the two levels. */
export function permissionsWithin(
    wanted: InstallationScope["permissions"],
    limit: Readonly<Record<string, string>>
): InstallationScope["permissions"] {
    const out: Record<string, "read" | "write"> = {};
    for (const [name, level] of Object.entries(wanted)) {
        const held = limit[name];
        if (held !== "read" && held !== "write") continue;
        out[name] = LEVEL[held] < LEVEL[level] ? held : level;
    }
    return out;
}

export function readsContentsOnly(permissions: InstallationScope["permissions"]): boolean {
    return Object.keys(permissions).length === 1 && permissions.contents === "read";
}

/**
 * The permissions asked for, cut to what the installation was granted: a write
 * it holds only as read becomes read, and one it does not hold at all is left
 * out, since asking GitHub for more than the installation has refuses the whole
 * token. An installation whose grant was never recorded, or that holds none of
 * them, is asked as-is and GitHub's refusal stands.
 */
export function withinGrant(
    wanted: InstallationScope["permissions"],
    granted: Readonly<Record<string, string>> | undefined
): InstallationScope["permissions"] {
    if (!granted || Object.keys(granted).length === 0) return wanted;
    const out = permissionsWithin(wanted, granted);
    // An empty list would be read as "everything the installation has".
    return Object.keys(out).length > 0 ? out : wanted;
}

/** A token in git's credential-helper format. A token is a GitHub-issued string
 *  with no newline, and one that had one is refused rather than let it write a
 *  second key into git's answer. */
export function gitCredentialAnswer(token: string): string {
    if (/[\r\n\0]/.test(token)) return "";
    return `username=x-access-token\npassword=${token}\n`;
}
