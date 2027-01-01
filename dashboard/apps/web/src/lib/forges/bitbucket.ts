/**
 * What Deploy asks Bitbucket Cloud, whose API shares nothing with the others
 * (https://api.bitbucket.org/swagger.json): pages follow a `next` address, and an
 * account's repositories are listed one workspace at a time.
 *
 * Failures are thrown; `client` turns them into the answer each question has for
 * "could not tell".
 *
 * Server-only.
 */

import { z } from "zod";
import * as request from "./request";
import { repositoryKey, repositoryUrl } from "./address";
import type { CommitStatus } from "@/lib/deploy/ci-wait";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import type { CommitInfo, OpenPullRequest } from "@/lib/github-service";

type Forge = request.Forge;

/** Workspaces whose repositories are listed; the picker takes an address too. */
const WORKSPACES_MOST = 20;
const PAGE = 100;
/** Pull requests come fifty at a time at most. */
const PULLS_PAGE = 50;
const ROW_PAGES = 10;
const TREE_PAGES = 20;
/** Folders deep a repository is read when working out how to build it. */
const TREE_DEPTH = 8;

const enc = encodeURIComponent;
const repo = (path: string) => `/repositories/${path.split("/").map(enc).join("/")}`;
const href = z.object({ href: z.string() }).nullish();
const person = z
    .object({
        nickname: z.string().nullish(),
        display_name: z.string().nullish(),
        links: z.object({ avatar: href }).nullish()
    })
    .nullish();
const nameOf = (who: z.output<typeof person>) => who?.display_name || who?.nickname || null;

async function pages<S extends z.ZodType>(
    forge: Forge,
    path: string,
    row: S,
    most: number
): Promise<{ rows: z.output<S>[]; whole: boolean }> {
    const schema = z.object({ values: z.array(row).default([]), next: z.string().optional() });
    const base = request.apiBase(forge);
    const rows: z.output<S>[] = [];
    let at: string | null = path;
    for (let page = 0; at !== null && page < most; page += 1) {
        const read: { data: z.output<typeof schema> } = await request.read(forge, at, schema);
        rows.push(...(read.data.values as z.output<S>[]));
        // The token goes with the next page as well, so only on this server.
        const next: string | undefined = read.data.next;
        at = next?.startsWith(`${base}/`) ? next.slice(base.length) : null;
    }
    return { rows, whole: at === null };
}

export async function account(forge: Forge): Promise<request.ForgeAccount> {
    const { data } = await request.read(
        forge,
        "/user",
        z.object({ uuid: z.string().min(1), username: z.string().nullish() }).and(
            z.object({
                nickname: z.string().nullish(),
                display_name: z.string().nullish(),
                links: z.object({ avatar: href }).nullish()
            })
        )
    );
    const login = data.username || data.nickname || data.display_name;
    if (!login) throw request.unreadable(forge, 200);
    return { id: data.uuid, login, avatarUrl: request.secureUrl(data.links?.avatar?.href) };
}

const repository = z.object({
    full_name: z.string().min(1),
    is_private: z.boolean().default(true),
    mainbranch: z.object({ name: z.string() }).nullish(),
    updated_on: z.string().nullish()
});
const fromRow = (forge: Forge, row: z.output<typeof repository>): request.ForgeRepo => ({
    fullName: row.full_name,
    defaultBranch: row.mainbranch?.name || "main",
    private: row.is_private,
    url: repositoryUrl(forge, row.full_name),
    host: "bitbucket"
});

async function repositories(forge: Forge, query: string, most: number): Promise<request.ForgeRepo[]> {
    const access = z.object({ workspace: z.object({ slug: z.string().min(1) }) });
    const { rows } = await pages(forge, `/user/workspaces?pagelen=${PAGE}`, access, 1);
    const lists = await Promise.all(
        rows.slice(0, WORKSPACES_MOST).map(({ workspace }) =>
            // One workspace may want its own sign-in; the others still list.
            pages(forge, `/repositories/${enc(workspace.slug)}?role=member${query}`, repository, most).catch(
                () => ({ rows: [] })
            )
        )
    );
    return lists
        .flatMap((list) => list.rows)
        .sort((left, right) => (right.updated_on ?? "").localeCompare(left.updated_on ?? ""))
        .map((row) => fromRow(forge, row));
}

export const list = (forge: Forge): Promise<request.ForgeRepo[]> =>
    repositories(forge, `&sort=-updated_on&pagelen=${PAGE}`, 2);

export function search(forge: Forge, term: string): Promise<request.ForgeRepo[]> {
    // The filter is a language of its own: what was typed stays inside its quotes.
    const name = (term.split("/").pop() ?? "").replace(/["\\]/g, "").trim();
    if (!name) return Promise.resolve([]);
    return repositories(forge, `&pagelen=20&q=${enc(`name ~ "${name}"`)}`, 1);
}

export async function one(forge: Forge, path: string): Promise<request.ForgeRepo> {
    return fromRow(forge, (await request.read(forge, repo(path), repository)).data);
}

const commit = z.object({
    hash: z.string().min(7),
    message: z.string().default(""),
    author: z.object({ raw: z.string().nullish(), user: person }).nullish()
});

const REFS_MOST = 4 * 1024 * 1024;
const KNOWN_MOST = 500;
/** Commits already read, which never change. */
const known = new Map<string, CommitInfo>();

/**
 * Where a branch is, asked the way git asks. A followed branch is looked at every
 * minute, and the API allows an hour of that for a handful of services; cloning
 * has a limit sixty times higher. Null leaves the question to the API.
 */
async function headOf(forge: Forge, path: string, ref: string): Promise<string | null> {
    try {
        const secret = Buffer.from(`x-token-auth:${forge.token}`).toString("base64");
        const response = await configuredRequest(
            `${repositoryUrl(forge, path)}.git/info/refs?service=git-upload-pack`,
            { headers: forge.token ? { Authorization: `Basic ${secret}` } : {}, timeoutMs: 15_000 },
            { allowPrivate: false }
        );
        const bytes = response.ok ? await readCapped(response as never, REFS_MOST) : null;
        if (!bytes) return null;
        const name = ref === "HEAD" ? ref : `refs/heads/${ref}`;
        for (const line of new TextDecoder().decode(bytes).split("\n")) {
            const found = /([0-9a-f]{40}) ([^\0]+)/.exec(line);
            if (found?.[2] === name) return found[1] ?? null;
        }
    } catch {
        // The API is asked instead, and says what is wrong.
    }
    return null;
}

/** The commit a branch or commit id names. */
export async function latest(forge: Forge, path: string, ref: string): Promise<CommitInfo | null> {
    // Only what git has just said this account may read is answered from memory.
    const head = /^[0-9a-f]{7,40}$/.test(ref) ? null : await headOf(forge, path, ref);
    const remembered = head ? known.get(`${path}@${head}`) : undefined;
    if (remembered) return remembered;
    const found = await commitAt(forge, path, head ?? ref);
    if (found && head) {
        const oldest = known.size >= KNOWN_MOST ? known.keys().next().value : undefined;
        if (oldest) known.delete(oldest);
        known.set(`${path}@${head}`, found);
    }
    return found;
}

async function commitAt(forge: Forge, path: string, ref: string): Promise<CommitInfo | null> {
    const { rows } = await pages(forge, `${repo(path)}/commits/${enc(ref)}?pagelen=1`, commit, 1);
    const found = rows[0];
    if (!found) return null;
    const written = found.author?.raw?.replace(/\s*<[^>]*>\s*$/, "").trim();
    return {
        sha: found.hash,
        message: found.message,
        authorName: nameOf(found.author?.user) || written || null,
        authorAvatarUrl: request.secureUrl(found.author?.user?.links?.avatar?.href)
    };
}

export async function tags(forge: Forge, path: string): Promise<{ name: string; sha: string }[]> {
    const row = z.object({ name: z.string(), target: z.object({ hash: z.string() }) });
    const at = `${repo(path)}/refs/tags?sort=-target.date&pagelen=${PAGE}`;
    return (await pages(forge, at, row, ROW_PAGES)).rows.map((tag) => ({
        name: tag.name,
        sha: tag.target.hash
    }));
}

/** What `head` has that `base` does not. */
export async function comparison(
    forge: Forge,
    path: string,
    base: string,
    head: string
): Promise<{ aheadBy: number; files: string[] | null; url: string }> {
    const file = z.object({ path: z.string() }).nullish();
    const [ahead, changed] = await Promise.all([
        pages(
            forge,
            `${repo(path)}/commits/${enc(head)}?exclude=${enc(base)}&pagelen=${PAGE}`,
            z.object({ hash: z.string() }),
            ROW_PAGES
        ),
        // The changed side comes first here, the other way round from git's.
        pages(
            forge,
            `${repo(path)}/diffstat/${enc(head)}..${enc(base)}?topic=true&pagelen=${PAGE}`,
            z.object({ old: file, new: file }),
            ROW_PAGES
        )
    ]);
    const names = changed.rows.flatMap((row) => [row.new?.path, row.old?.path]);
    return {
        aheadBy: ahead.rows.length,
        files: changed.whole
            ? [...new Set(names.filter((name): name is string => Boolean(name)))]
            : null,
        url: `${repositoryUrl(forge, path)}/branches/compare/${enc(head)}..${enc(base)}`
    };
}

const pull = z.object({
    id: z.number().int().positive(),
    title: z.string().default(""),
    created_on: z.string().nullish(),
    author: person,
    source: z.object({
        branch: z.object({ name: z.string() }),
        commit: z.object({ hash: z.string() }).nullish(),
        repository: z.object({ full_name: z.string() }).nullish()
    })
});

export async function pulls(forge: Forge, path: string): Promise<OpenPullRequest[]> {
    const at = `${repo(path)}/pullrequests?state=OPEN&pagelen=${PULLS_PAGE}`;
    const { rows } = await pages(forge, at, pull, ROW_PAGES);
    return rows.flatMap((row) =>
        row.source.commit
            ? {
                  number: row.id,
                  title: row.title,
                  headBranch: row.source.branch.name,
                  headSha: row.source.commit.hash,
                  headRepo: row.source.repository
                      ? repositoryKey(forge, row.source.repository.full_name)
                      : null,
                  openedAt: row.created_on ?? null,
                  authorName: nameOf(row.author),
                  authorAvatarUrl: request.secureUrl(row.author?.links?.avatar?.href)
              }
            : []
    );
}

export async function pullState(forge: Forge, path: string, number: number): Promise<string> {
    const at = `${repo(path)}/pullrequests/${number}`;
    const { data } = await request.read(forge, at, z.object({ state: z.string() }));
    return data.state.toLowerCase();
}

const STATES: Readonly<Record<string, CommitStatus["state"]>> = {
    SUCCESSFUL: "success",
    FAILED: "failure",
    STOPPED: "failure"
};

export async function checks(forge: Forge, path: string, sha: string): Promise<CommitStatus[]> {
    const row = z.object({ key: z.string().nullish(), name: z.string().nullish(), state: z.string() });
    const at = `${repo(path)}/commit/${enc(sha)}/statuses?pagelen=${PAGE}`;
    return (await pages(forge, at, row, ROW_PAGES)).rows.map((status) => ({
        context: status.name || status.key || "build",
        state: STATES[status.state] ?? "pending"
    }));
}

/** The commit a branch is at: a branch with a slash in its name cannot be named
 *  where files are read from. */
async function sourceAt(forge: Forge, path: string, branch: string): Promise<string> {
    const at = (await latest(forge, path, branch))?.sha;
    if (!at) throw request.unreadable(forge, 200);
    return `${repo(path)}/src/${at}`;
}

/** Fills `entries` as it reads, so what was read before a failure is kept. */
export async function tree(
    forge: Forge,
    path: string,
    branch: string,
    entries: Map<string, "blob" | "tree">
): Promise<void> {
    const row = z.object({ path: z.string().min(1), type: z.string() });
    const root = await sourceAt(forge, path, branch);
    const add = (rows: readonly z.output<typeof row>[]) => {
        for (const entry of rows)
            if (entry.type === "commit_file") entries.set(entry.path, "blob");
            else if (entry.type === "commit_directory") entries.set(entry.path, "tree");
    };
    // The top level first: the deeper read stops at a ceiling.
    add((await pages(forge, `${root}/?pagelen=${PAGE}`, row, 2)).rows);
    add((await pages(forge, `${root}/?pagelen=${PAGE}&max_depth=${TREE_DEPTH}`, row, TREE_PAGES)).rows);
}

export async function file(forge: Forge, path: string, branch: string, name: string): Promise<Response> {
    const root = await sourceAt(forge, path, branch);
    return request.call(forge, `${root}/${name.split("/").map(enc).join("/")}`);
}
