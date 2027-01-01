/**
 * Who a Git server other than GitHub is asked as.
 *
 * The same rule `github-access` keeps: something somebody asks for is asked as
 * them, and work nobody is watching - a build, the auto-deploy check, previews -
 * as whoever owns the project. There is no credential of the instance's behind
 * these, so with no account connected only public repositories on the servers in
 * `PUBLIC_FORGES` are read.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { CloneIdentity } from "@/lib/github-access";
import { listConnections, readCredential } from "@/lib/connections/store";
import { ForgeError, listRepos, readRepo, searchRepos, type Forge, type ForgeRepo } from "./client";
import {
    GITLAB_COM,
    isRepositoryKey,
    PUBLIC_FORGES,
    repositoryKey,
    repositoryOn,
    repositoryUrl,
    type ForgeAddress,
    type ForgeKind
} from "./address";

const KINDS: readonly ForgeKind[] = ["gitlab", "gitea", "bitbucket"];

/** One connected account on one server. */
export interface ForgeCredential extends Forge {
    readonly token: string;
    readonly login: string;
    readonly connectionId: string;
}

/** Every account this person connected on a Git server other than GitHub. One
 *  whose credential cannot be read is left out. */
export async function forgeCredentials(userId: string): Promise<ForgeCredential[]> {
    const lists = await Promise.all(KINDS.map((kind) => listConnections(userId, kind)));
    const links = lists.flat().filter((link) => link.method === "token");
    if (links.length === 0) return [];
    // Asked each time rather than stored: somebody who stops being an
    // administrator stops reaching the private network with it.
    const person = await prisma.user.findUnique({
        where: { id: userId },
        select: { isAdmin: true }
    });
    const found = await Promise.all(
        links.map(async (link): Promise<ForgeCredential[]> => {
            const credential = await readCredential(link.id).catch(() => null);
            const kind = link.provider as ForgeKind;
            const base = credential?.instance ?? (kind === "gitlab" ? GITLAB_COM : null);
            if (!credential?.token || !base) return [];
            return [
                {
                    kind,
                    base,
                    token: credential.token,
                    allowPrivate: person?.isAdmin === true,
                    // The name on the card also says which server it is on.
                    login: link.label.split("@")[0] ?? link.label,
                    connectionId: link.id
                }
            ];
        })
    );
    return found.flat();
}

/** A repository on one of these servers, and who it is read as. */
export interface ForgeRepository {
    readonly forge: Forge;
    readonly path: string;
    /** Its name wherever GitHub's would be `owner/repo` (`repositoryKey`). */
    readonly key: string;
    /** The connected account, or null when it is read as nobody. */
    readonly login: string | null;
    readonly connectionId: string | null;
}

/** Which account a repository is read as: the one it belongs to, else the first
 *  connected on that server, else nobody. Null when no known server has it. Pure. */
export function forgeRepositoryFor(
    credentials: readonly ForgeCredential[],
    repoUrl: string
): ForgeRepository | null {
    const mine = credentials.flatMap((credential) => {
        const path = repositoryOn(credential, repoUrl);
        return path ? [{ credential, path }] : [];
    });
    const owned = mine.find(
        ({ credential, path }) =>
            path.split("/")[0]?.toLowerCase() === credential.login.toLowerCase()
    );
    const chosen = owned ?? mine[0];
    if (chosen) {
        const { credential, path } = chosen;
        return {
            forge: credential,
            path,
            key: repositoryKey(credential, path),
            login: credential.login,
            connectionId: credential.connectionId
        };
    }
    for (const open of PUBLIC_FORGES) {
        const path = repositoryOn(open, repoUrl);
        if (path)
            return {
                forge: { ...open, token: null, allowPrivate: false },
                path,
                key: repositoryKey(open, path),
                login: null,
                connectionId: null
            };
    }
    return null;
}

/** The repository behind an address, read as this person. */
export async function forgeRepository(
    userId: string | null,
    repoUrl: string
): Promise<ForgeRepository | null> {
    if (!/^https?:\/\//i.test(repoUrl.trim())) return null;
    const credentials = userId ? await forgeCredentials(userId).catch(() => []) : [];
    return forgeRepositoryFor(credentials, repoUrl);
}

const PULL_PAGES: Readonly<Record<ForgeKind, string>> = {
    gitlab: "-/merge_requests",
    gitea: "pulls",
    bitbucket: "pull-requests"
};

/**
 * Where a preview's pull request opens. The repository is known here only by its
 * name, so which server it is comes from the project owner's connections.
 */
export async function pullUrls(
    ownerId: string,
    names: readonly string[]
): Promise<(name: string, number: number) => string | null> {
    const forges: ForgeAddress[] = [...PUBLIC_FORGES];
    if (names.some(isRepositoryKey))
        forges.unshift(...(await forgeCredentials(ownerId).catch(() => [])));
    return (name, number) => {
        if (!isRepositoryKey(name)) return `https://github.com/${name}/pull/${number}`;
        const forge = forges.find((one) => name.startsWith(repositoryKey(one, "")));
        if (!forge) return null;
        const path = name.slice(repositoryKey(forge, "").length);
        return `${repositoryUrl(forge, path)}/${PULL_PAGES[forge.kind]}/${number}`;
    };
}

/** The name a token goes beside. Gitea wants the account's own. */
const CLONE_NAMES: Partial<Record<ForgeKind, string>> = {
    gitlab: "oauth2",
    bitbucket: "x-token-auth"
};

/** Who a clone goes out as, or null for one that goes out as nobody. */
export function forgeCloneIdentity(repository: ForgeRepository): CloneIdentity | null {
    const { forge, login } = repository;
    if (!forge.token || !login) return null;
    const user = CLONE_NAMES[forge.kind] ?? login;
    const secret = Buffer.from(`${user}:${forge.token}`).toString("base64");
    return { header: `Authorization: Basic ${secret}`, as: login };
}

/** Whether anybody can read it, with no account. */
async function isOpen({ forge, path }: ForgeRepository): Promise<boolean> {
    return Boolean(await readRepo({ ...forge, token: null }, path).catch(() => null));
}

/**
 * Why a build cannot reach its own source, or null when it can or when the
 * server did not say. Asked before a deploy starts.
 */
export async function forgeRepoReach(
    userId: string | null,
    repoUrl: string
): Promise<string | null> {
    const repository = await forgeRepository(userId, repoUrl);
    if (!repository) return null;
    const { forge, path, key, login } = repository;
    let refused = false;
    try {
        if (await readRepo(forge, path)) return null;
    } catch (error) {
        // Anything but a refused token is the server's trouble, and the clone
        // that follows says it better.
        if (!(error instanceof ForgeError) || error.status !== 401) return null;
        refused = true;
    }
    if (refused && userId && repository.connectionId) {
        // Loaded when a link is refused: every screen of Deploy reads this module,
        // and that one brings each provider's sign-in with it.
        const { noteConnectionRefused } = await import("@/lib/connections/health");
        await noteConnectionRefused(userId, forge.kind, repository.connectionId).catch(
            () => undefined
        );
    }
    // A public repository needs no account, whatever this one's is worth.
    if (login && (await isOpen(repository))) return null;
    if (refused && login)
        return `The account ${login} on ${new URL(forge.base).host} has stopped working. Connect it again under Connected accounts, then deploy again.`;
    return login
        ? `The connected account ${login} cannot see ${key}. Give it access there, or connect the account that has it under Connected accounts.`
        : `This deploy needs an account: ${key} is private, or it is not there. Connect the account that can see it under Connected accounts.`;
}

/**
 * Why this person may not point a service at `repoUrl`, or null when they may.
 *
 * The clone goes out as the project's owner, so a repository only the owner can
 * see is refused to anybody else: they could read it back out of the build.
 */
export async function forgeRepoChoiceRefusal(
    chooser: { readonly id: string; readonly isAdmin: boolean },
    ownerId: string,
    repoUrl: string
): Promise<string | null> {
    if (chooser.isAdmin || chooser.id === ownerId) return null;
    const lent = await forgeRepository(ownerId, repoUrl);
    // Nothing of the owner's to lend: it is cloned as nobody.
    if (!lent?.login) return null;
    const mine = await forgeRepository(chooser.id, repoUrl);
    if (mine?.login && (await readRepo(mine.forge, mine.path).catch(() => null))) return null;
    if (await isOpen(lent)) return null;
    return `None of your connected accounts can see ${lent.key}. Connect the account that has access to it under Connected accounts, then try again.`;
}

/** What the picker offers from these servers. One that does not answer is left out. */
export async function forgeRepoList(
    userId: string
): Promise<{ connected: boolean; repos: ForgeRepo[] }> {
    const credentials = await forgeCredentials(userId).catch(() => []);
    const lists = await Promise.all(credentials.map((one) => listRepos(one).catch(() => [])));
    return { connected: credentials.length > 0, repos: distinct(lists.flat()) };
}

export async function forgeRepoSearch(userId: string, term: string): Promise<ForgeRepo[]> {
    const credentials = await forgeCredentials(userId).catch(() => []);
    const lists = await Promise.all(
        credentials.map((one) => searchRepos(one, term).catch(() => []))
    );
    return distinct(lists.flat());
}

function distinct(repos: readonly ForgeRepo[]): ForgeRepo[] {
    return [...new Map(repos.map((repo) => [repo.url, repo])).values()];
}
