/**
 * Git servers other than GitHub, read from an address: gitlab.com, a GitLab
 * somebody runs themselves, Bitbucket, and any Gitea or Forgejo.
 *
 * Pure and free of Node imports, so the connect dialog checks an address as it
 * is typed with the rule the server applies.
 */

import { parseGithubRepo } from "@/lib/repo-reference";
import { isPrivateLanHost } from "@/lib/computers/lan-hosts";

export type ForgeKind = "gitlab" | "gitea" | "bitbucket";

/** Where a server is: its kind and the address everything on it starts with. */
export interface ForgeAddress {
    readonly kind: ForgeKind;
    readonly base: string;
}

export const GITLAB_COM = "https://gitlab.com";
export const BITBUCKET_ORG = "https://bitbucket.org";

/** Servers anybody can read a public repository from with no account. */
export const PUBLIC_FORGES: readonly ForgeAddress[] = [
    { kind: "gitlab", base: GITLAB_COM },
    { kind: "bitbucket", base: BITBUCKET_ORG },
    { kind: "gitea", base: "https://codeberg.org" },
    { kind: "gitea", base: "https://gitea.com" }
];

const ADDRESS_MOST = 512;

/** A name only a private network answers for: `git`, `git.local`, `git.home.arpa`. */
const LOCAL_NAME = /^[^.:]+$|\.(?:local|lan|home|internal|home\.arpa)$/;

/** Whether a host is one that only exists on somebody's own network. */
export function isLocalHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return isPrivateLanHost(host) || LOCAL_NAME.test(host);
}

/**
 * A server's address in the one form it is kept in: scheme and host, plus the
 * path when it is served under one, with no trailing slash. `https://` is
 * assumed. Plain `http://` is taken on a private network only, because the token
 * travels with every call. Null for anything else.
 */
export function forgeAddress(input: string): string | null {
    const text = input.trim();
    if (!text || text.length > ADDRESS_MOST) return null;
    let url: URL;
    try {
        url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
        return null;
    }
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalHost(url.hostname)))
        return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

const SEGMENT = /^[A-Za-z0-9_.][A-Za-z0-9_.+-]*$/;

/**
 * The repository an address names on one server - `group/subgroup/app` on
 * GitLab, `owner/app` on the others - or null when it is not one of its
 * repositories. Takes the clone address and any page inside the repository.
 */
export function repositoryOn(forge: ForgeAddress, address: string): string | null {
    let url: URL;
    let base: URL;
    try {
        url = new URL(address.trim());
        base = new URL(forge.base);
    } catch {
        return null;
    }
    // The whole origin and whole path segments: what hangs on the answer is
    // whether a token is sent there.
    if (url.origin !== base.origin) return null;
    const root = base.pathname.replace(/\/+$/, "");
    if (root && !url.pathname.startsWith(`${root}/`)) return null;
    let parts = url.pathname.slice(root.length).split("/").filter(Boolean);
    if (forge.kind === "gitlab") {
        const page = parts.indexOf("-");
        if (page >= 0) parts = parts.slice(0, page);
    } else parts = parts.slice(0, 2);
    const last = parts.pop()?.replace(/\.git$/i, "");
    if (!last || parts.length === 0) return null;
    parts.push(last);
    return parts.every((part) => SEGMENT.test(part) && !/^\.+$/.test(part))
        ? parts.join("/")
        : null;
}

/** The address a repository is cloned from, and opened at. */
export function repositoryUrl(forge: Pick<ForgeAddress, "base">, path: string): string {
    return `${forge.base}/${path}`;
}

/**
 * How a repository off GitHub is named where GitHub's are `owner/repo`: its
 * address without the scheme, lower-cased. It always has a third part, which a
 * GitHub name never has, so the two are never taken for each other.
 */
export function repositoryKey(forge: Pick<ForgeAddress, "base">, path: string): string {
    return `${forge.base.replace(/^https?:\/\//, "")}/${path}`.toLowerCase();
}

/** Whether a name is `repositoryKey`'s rather than GitHub's `owner/repo`. */
export function isRepositoryKey(name: string): boolean {
    return name.split("/").length > 2;
}

/** The part of a repository's name people read: no server in front. */
export function shortRepositoryName(name: string): string {
    return isRepositoryKey(name) ? name.split("/").slice(1).join("/") : name;
}

/**
 * The name of the repository at an address, lower-cased: "owner/repo" on GitHub
 * and `repositoryKey`'s form for the clone address of any other server, known
 * or not. Null for an address that names none.
 */
export function repositoryName(repoUrl: string): string | null {
    const github = parseGithubRepo(repoUrl);
    if (github) return `${github.owner}/${github.repo}`.toLowerCase();
    try {
        const url = new URL(repoUrl.trim());
        if (url.protocol !== "https:" && url.protocol !== "http:") return null;
        const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "").replace(/^\/+/, "");
        return path.includes("/") ? `${url.host}/${path}`.toLowerCase() : null;
    } catch {
        return null;
    }
}
