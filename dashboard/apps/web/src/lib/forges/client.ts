/**
 * What Deploy asks a Git server that is not GitHub: GitLab's REST v4
 * (docs.gitlab.com/api) and the v1 API Gitea and Forgejo share
 * (docs.gitea.com/api). One shape out, whichever it was.
 *
 * Every answer goes through a schema, and an address on a private network is
 * reached only for a connection an administrator made (`allowPrivate`).
 *
 * Server-only.
 */

import { z } from "zod";
import type { CommitStatus } from "@/lib/deploy/ci-wait";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import { repositoryKey, repositoryUrl, type ForgeAddress, type ForgeKind } from "./address";
import type { CommitDistance, CommitInfo, OpenPullRequest, RepoReader } from "@/lib/github-service";

/** A server, and who it is being asked as. */
export interface Forge extends ForgeAddress {
    /** Null reads what anybody can. */
    readonly token: string | null;
    readonly allowPrivate: boolean;
}

export interface ForgeAccount {
    readonly id: string;
    readonly login: string;
    readonly avatarUrl: string | null;
}

export interface ForgeRepo {
    /** `group/app`, as the server writes it. */
    readonly fullName: string;
    readonly defaultBranch: string;
    readonly private: boolean;
    readonly url: string;
    readonly host: ForgeKind;
}

export class ForgeError extends Error {
    public constructor(
        message: string,
        /** The HTTP status, or null when nothing answered. */
        public readonly status: number | null,
        /** The address is on a private network this connection may not reach. */
        public readonly refusedAddress = false
    ) {
        super(message);
        this.name = "ForgeError";
    }
}

const TIMEOUT_MS = 15_000;
const JSON_MOST = 8 * 1024 * 1024;
const FILE_MOST = 64 * 1024;
const GITLAB_PAGE = 100;
/** Gitea answers 50 rows at most unless its operator raised it. */
const GITEA_PAGE = 50;
/** Pages of an account's repositories read; the search reaches the rest. */
const REPO_PAGES = 5;
const ROW_PAGES = 10;
const TREE_PAGES = 20;

const enc = encodeURIComponent;
const hostOf = (forge: Forge) => forge.base.replace(/^https?:\/\//, "");
const project = (path: string) => `/projects/${enc(path)}`;
const repo = (path: string) => `/repos/${path.split("/").map(enc).join("/")}`;
const unreadable = (forge: Forge, status: number) =>
    new ForgeError(`${hostOf(forge)} sent an answer that could not be read.`, status);

function headersOf(forge: Forge): Record<string, string> {
    if (!forge.token) return {};
    return forge.kind === "gitlab"
        ? { "PRIVATE-TOKEN": forge.token }
        : { Authorization: `token ${forge.token}` };
}

async function call(forge: Forge, path: string, sent?: unknown): Promise<Response> {
    let address = `${forge.base}${forge.kind === "gitlab" ? "/api/v4" : "/api/v1"}${path}`;
    // A renamed project answers with a redirect to its new place. Followed on
    // the same server only: the token goes with it.
    for (let hop = 0; hop < 3; hop += 1) {
        let response: Response;
        try {
            response = await configuredRequest(
                address,
                {
                    ...(sent === undefined ? {} : { method: "POST", body: JSON.stringify(sent) }),
                    headers: {
                        Accept: "application/json",
                        ...(sent === undefined ? {} : { "Content-Type": "application/json" }),
                        ...headersOf(forge)
                    },
                    timeoutMs: TIMEOUT_MS
                },
                { allowPrivate: forge.allowPrivate }
            );
        } catch (error) {
            const refused = error instanceof Error && error.name === "RefusedAddressError";
            throw new ForgeError(`${hostOf(forge)} could not be reached.`, null, refused);
        }
        const location =
            sent === undefined && response.status >= 300 && response.status < 400
                ? response.headers.get("location")
                : null;
        if (!location && response.ok) return response;
        await response.body?.cancel().catch(() => undefined);
        if (!location)
            throw new ForgeError(`${hostOf(forge)} answered ${response.status}.`, response.status);
        const next = new URL(location, address);
        if (next.origin !== new URL(forge.base).origin) break;
        address = next.href;
    }
    throw new ForgeError(`${hostOf(forge)} sent the request somewhere else.`, null);
}

async function read<S extends z.ZodType>(
    forge: Forge,
    path: string,
    schema: S,
    sent?: unknown
): Promise<{ data: z.output<S>; headers: Headers }> {
    const response = await call(forge, path, sent);
    const bytes = await readCapped(response as never, JSON_MOST);
    let body: unknown;
    try {
        body = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;
    } catch {
        body = undefined;
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw unreadable(forge, response.status);
    return { data: parsed.data, headers: response.headers };
}

/** Rows page after page, until the last one or `most` pages. */
async function pages<S extends z.ZodType>(
    forge: Forge,
    path: string,
    row: S,
    most: number
): Promise<z.output<S>[]> {
    const rows: z.output<S>[] = [];
    const size =
        forge.kind === "gitlab" ? `per_page=${GITLAB_PAGE}` : `limit=${GITEA_PAGE}`;
    const join = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= most; page += 1) {
        const { data, headers } = await read(
            forge,
            `${path}${join}${size}&page=${page}`,
            z.array(row)
        );
        rows.push(...data);
        // GitLab names the next page. Gitea links to it, whatever length its
        // operator set the pages to.
        const more =
            forge.kind === "gitlab"
                ? Boolean(headers.get("x-next-page"))
                : /rel="next"/.test(headers.get("link") ?? "");
        if (!more || data.length === 0) break;
    }
    return rows;
}

/** An avatar only when a page served over HTTPS can show it. */
const picture = (url: string | null | undefined) => (url?.startsWith("https://") ? url : null);

/** Whose token it is. */
export async function readAccount(forge: Forge): Promise<ForgeAccount> {
    const { data } = await read(
        forge,
        "/user",
        z.object({
            id: z.number().int(),
            username: z.string().optional(),
            login: z.string().optional(),
            avatar_url: z.string().nullish()
        })
    );
    const login = forge.kind === "gitlab" ? data.username : data.login;
    if (!login) throw unreadable(forge, 200);
    return { id: String(data.id), login, avatarUrl: picture(data.avatar_url) };
}

const gitlabProject = z.object({
    path_with_namespace: z.string().min(1),
    default_branch: z.string().nullish(),
    visibility: z.string().default("private")
});
const giteaRepo = z.object({
    full_name: z.string().min(1),
    default_branch: z.string().nullish(),
    private: z.boolean().default(true),
    internal: z.boolean().default(false)
});

function fromGitlab(forge: Forge, row: z.output<typeof gitlabProject>): ForgeRepo {
    return {
        fullName: row.path_with_namespace,
        defaultBranch: row.default_branch || "main",
        private: row.visibility !== "public",
        url: repositoryUrl(forge, row.path_with_namespace),
        host: "gitlab"
    };
}

function fromGitea(forge: Forge, row: z.output<typeof giteaRepo>): ForgeRepo {
    return {
        fullName: row.full_name,
        defaultBranch: row.default_branch || "main",
        private: row.private || row.internal,
        url: repositoryUrl(forge, row.full_name),
        host: "gitea"
    };
}

const GITLAB_MINE =
    "/projects?membership=true&min_access_level=20&archived=false&order_by=last_activity_at";

/** The repositories this account reaches, the most recently active first on GitLab. */
export async function listRepos(forge: Forge): Promise<ForgeRepo[]> {
    if (forge.kind === "gitlab")
        return (await pages(forge, GITLAB_MINE, gitlabProject, REPO_PAGES)).map((row) =>
            fromGitlab(forge, row)
        );
    return (await pages(forge, "/user/repos", giteaRepo, REPO_PAGES)).map((row) =>
        fromGitea(forge, row)
    );
}

/** The account's repositories matching what was typed. */
export async function searchRepos(forge: Forge, term: string): Promise<ForgeRepo[]> {
    if (forge.kind === "gitlab") {
        const { data } = await read(
            forge,
            `${GITLAB_MINE}&search_namespaces=true&per_page=20&search=${enc(term)}`,
            z.array(gitlabProject)
        );
        return data.map((row) => fromGitlab(forge, row));
    }
    const { data } = await read(
        forge,
        `/repos/search?limit=20&q=${enc(term)}`,
        z.object({ data: z.array(giteaRepo) })
    );
    return data.data.map((row) => fromGitea(forge, row));
}

/** One repository, or null when this account cannot see it, which every server
 *  answers as not being there. Anything else it says is thrown: a server that
 *  refuses the question may still hand over the code. */
export async function readRepo(forge: Forge, path: string): Promise<ForgeRepo | null> {
    try {
        return forge.kind === "gitlab"
            ? fromGitlab(forge, (await read(forge, project(path), gitlabProject)).data)
            : fromGitea(forge, (await read(forge, repo(path), giteaRepo)).data);
    } catch (error) {
        if (error instanceof ForgeError && error.status === 404) return null;
        throw error;
    }
}

const gitlabCommit = z.object({
    id: z.string().min(7),
    message: z.string().default(""),
    author_name: z.string().nullish()
});
const giteaCommit = z.object({
    sha: z.string().min(7),
    commit: z.object({
        message: z.string().default(""),
        author: z.object({ name: z.string().nullish() }).nullish()
    }),
    author: z.object({ login: z.string().nullish(), avatar_url: z.string().nullish() }).nullish()
});

/** The commit a branch or commit id names; `HEAD` is the default branch's.
 *  Null when it could not be read. */
export async function latestCommit(
    forge: Forge,
    path: string,
    ref: string
): Promise<CommitInfo | null> {
    try {
        if (forge.kind === "gitlab") {
            const { data } = await read(
                forge,
                `${project(path)}/repository/commits/${enc(ref)}`,
                gitlabCommit
            );
            return {
                sha: data.id,
                message: data.message,
                authorName: data.author_name ?? null,
                authorAvatarUrl: null
            };
        }
        const at = ref === "HEAD" ? "" : `&sha=${enc(ref)}`;
        const { data } = await read(
            forge,
            `${repo(path)}/commits?limit=1&stat=false&verification=false&files=false${at}`,
            z.array(giteaCommit)
        );
        const commit = data[0];
        if (!commit) return null;
        return {
            sha: commit.sha,
            message: commit.commit.message,
            authorName: commit.author?.login || commit.commit.author?.name || null,
            authorAvatarUrl: picture(commit.author?.avatar_url)
        };
    } catch {
        return null;
    }
}

/** A repository's tags with the commit each points at, newest first as both
 *  servers list them, or null when it would not say. */
export async function listTags(
    forge: Forge,
    path: string
): Promise<{ name: string; sha: string }[] | null> {
    try {
        if (forge.kind === "gitlab") {
            const row = z.object({ name: z.string(), commit: z.object({ id: z.string() }) });
            const rows = await pages(forge, `${project(path)}/repository/tags`, row, ROW_PAGES);
            return rows.map((tag) => ({ name: tag.name, sha: tag.commit.id }));
        }
        const row = z.object({ name: z.string(), commit: z.object({ sha: z.string() }) });
        const rows = await pages(forge, `${repo(path)}/tags`, row, ROW_PAGES);
        return rows.map((tag) => ({ name: tag.name, sha: tag.commit.sha }));
    } catch {
        return null;
    }
}

interface Comparison {
    readonly aheadBy: number;
    /** Null when the list is not known to be whole. */
    readonly files: string[] | null;
    readonly url: string;
}

async function compare(
    forge: Forge,
    path: string,
    base: string,
    head: string
): Promise<Comparison | null> {
    const page = forge.kind === "gitlab" ? "/-/compare/" : "/compare/";
    const range = `${enc(base)}...${enc(head)}`;
    const url = `${repositoryUrl(forge, path)}${page}${range}`;
    try {
        if (forge.kind === "gitlab") {
            const { data } = await read(
                forge,
                `${project(path)}/repository/compare?from=${enc(base)}&to=${enc(head)}`,
                z.object({
                    commits: z.array(z.object({ id: z.string() })),
                    diffs: z
                        .array(z.object({ old_path: z.string(), new_path: z.string() }))
                        .default([]),
                    compare_timeout: z.boolean().default(false)
                })
            );
            const files = data.diffs.flatMap((diff) => [diff.new_path, diff.old_path]);
            return {
                aheadBy: data.commits.length,
                files: data.compare_timeout ? null : [...new Set(files)],
                url
            };
        }
        const files = z.array(z.object({ filename: z.string() })).nullish();
        const { data } = await read(
            forge,
            `${repo(path)}/compare/${range}`,
            z.object({
                total_commits: z.number().int().nonnegative(),
                commits: z.array(z.object({ files })).nullish()
            })
        );
        const commits = data.commits ?? [];
        // Each commit names its own files, so a comparison longer than the
        // commits it lists leaves some of them out.
        const whole =
            commits.length === data.total_commits && commits.every((commit) => commit.files);
        const names = commits.flatMap((commit) => (commit.files ?? []).map((one) => one.filename));
        return { aheadBy: data.total_commits, files: whole ? [...new Set(names)] : null, url };
    } catch {
        return null;
    }
}

export async function compareCommits(
    forge: Forge,
    path: string,
    base: string,
    head: string
): Promise<CommitDistance | null> {
    const found = await compare(forge, path, base, head);
    return found ? { aheadBy: found.aheadBy, htmlUrl: found.url } : null;
}

/** Paths changed between two commits. Empty means "could not tell", which the
 *  watch paths take as a reason to deploy. */
export async function changedFiles(
    forge: Forge,
    path: string,
    base: string,
    head: string
): Promise<string[]> {
    return (await compare(forge, path, base, head))?.files ?? [];
}

const gitlabPull = z.object({
    iid: z.number().int().positive(),
    title: z.string().default(""),
    source_branch: z.string(),
    sha: z.string().nullish(),
    source_project_id: z.number().nullish(),
    target_project_id: z.number(),
    created_at: z.string().nullish(),
    author: z.object({ username: z.string().nullish(), avatar_url: z.string().nullish() }).nullish()
});
const giteaPull = z.object({
    number: z.number().int().positive(),
    title: z.string().default(""),
    created_at: z.string().nullish(),
    user: z.object({ login: z.string().nullish(), avatar_url: z.string().nullish() }).nullish(),
    head: z.object({
        ref: z.string(),
        sha: z.string().nullish(),
        repo: z.object({ full_name: z.string() }).nullish()
    })
});

/** Open merge or pull requests, or null when they could not be read. A head
 *  branch in another repository is not named as this one, which is how a fork
 *  is told apart. */
export async function openPulls(forge: Forge, path: string): Promise<OpenPullRequest[] | null> {
    const own = repositoryKey(forge, path);
    try {
        if (forge.kind === "gitlab") {
            const at = `${project(path)}/merge_requests?state=opened`;
            return (await pages(forge, at, gitlabPull, ROW_PAGES)).flatMap((row) =>
                row.sha
                    ? {
                          number: row.iid,
                          title: row.title,
                          headBranch: row.source_branch,
                          headSha: row.sha,
                          headRepo: row.source_project_id === row.target_project_id ? own : null,
                          openedAt: row.created_at ?? null,
                          authorName: row.author?.username ?? null,
                          authorAvatarUrl: picture(row.author?.avatar_url)
                      }
                    : []
            );
        }
        const at = `${repo(path)}/pulls?state=open`;
        return (await pages(forge, at, giteaPull, ROW_PAGES)).flatMap((row) =>
            row.head.sha
                ? {
                      number: row.number,
                      title: row.title,
                      headBranch: row.head.ref,
                      headSha: row.head.sha,
                      headRepo: row.head.repo
                          ? repositoryKey(forge, row.head.repo.full_name)
                          : null,
                      openedAt: row.created_at ?? null,
                      authorName: row.user?.login ?? null,
                      authorAvatarUrl: picture(row.user?.avatar_url)
                  }
                : []
        );
    } catch {
        return null;
    }
}

/** Whether one is still open, or null when the server would not say. */
export async function pullIsOpen(
    forge: Forge,
    path: string,
    number: number
): Promise<boolean | null> {
    const at =
        forge.kind === "gitlab"
            ? `${project(path)}/merge_requests/${number}`
            : `${repo(path)}/pulls/${number}`;
    try {
        const { data } = await read(forge, at, z.object({ state: z.string() }));
        // GitLab locks one for the moment it takes to merge it.
        return ["open", "opened", "locked"].includes(data.state);
    } catch {
        return null;
    }
}

const PASSED = new Set(["success", "skipped", "warning", "manual"]);
const FAILED = new Set(["failure", "failed", "error", "canceled"]);

function status(context: string, state: string): CommitStatus {
    return {
        context,
        state: PASSED.has(state) ? "success" : FAILED.has(state) ? "failure" : "pending"
    };
}

/** What CI said about a commit, in the words GitHub's statuses use. */
export async function commitChecks(
    forge: Forge,
    path: string,
    sha: string
): Promise<{ status: number; statuses: CommitStatus[] }> {
    try {
        if (forge.kind === "gitlab") {
            const row = z.object({
                name: z.string(),
                status: z.string(),
                allow_failure: z.boolean().nullish()
            });
            const at = `${project(path)}/repository/commits/${enc(sha)}/statuses`;
            const rows = await pages(forge, at, row, ROW_PAGES);
            return {
                status: 200,
                statuses: rows.map((one) =>
                    status(
                        one.name,
                        one.allow_failure && FAILED.has(one.status) ? "success" : one.status
                    )
                )
            };
        }
        const { data } = await read(
            forge,
            `${repo(path)}/commits/${enc(sha)}/status?limit=${GITEA_PAGE}`,
            z.object({
                statuses: z.array(z.object({ context: z.string(), status: z.string() })).nullish()
            })
        );
        return {
            status: 200,
            statuses: (data.statuses ?? []).map((one) => status(one.context, one.status))
        };
    } catch (error) {
        return { status: (error instanceof ForgeError && error.status) || 0, statuses: [] };
    }
}

const treeEntry = z.object({ path: z.string().min(1), type: z.string() });

/** The files of a branch, for working out how to build it. */
export function forgeReader(forge: Forge, path: string, branch: string): RepoReader {
    return {
        async tree() {
            const entries = new Map<string, "blob" | "tree">();
            const add = (rows: readonly z.output<typeof treeEntry>[]) => {
                for (const row of rows)
                    if (row.type === "blob" || row.type === "tree") entries.set(row.path, row.type);
            };
            try {
                if (forge.kind === "gitlab") {
                    const at = `${project(path)}/repository/tree?ref=${enc(branch)}`;
                    // The top level first: the walk below stops at a ceiling, and
                    // what decides a build is mostly here.
                    add(await pages(forge, at, treeEntry, 2));
                    add(await pages(forge, `${at}&recursive=true`, treeEntry, TREE_PAGES));
                    return entries;
                }
                const at = `${repo(path)}/git/trees/${enc(branch)}?recursive=true&per_page=1000`;
                for (let page = 1; page <= TREE_PAGES; page += 1) {
                    const { data } = await read(
                        forge,
                        `${at}&page=${page}`,
                        z.object({
                            tree: z.array(treeEntry).nullish(),
                            truncated: z.boolean().default(false)
                        })
                    );
                    add(data.tree ?? []);
                    if (!data.truncated || !data.tree?.length) break;
                }
            } catch {
                // What was read is what is known.
            }
            return entries;
        },
        async text(file) {
            const at =
                forge.kind === "gitlab"
                    ? `${project(path)}/repository/files/${enc(file)}/raw`
                    : `${repo(path)}/raw/${file.split("/").map(enc).join("/")}`;
            try {
                const response = await call(forge, `${at}?ref=${enc(branch)}`);
                const bytes = await readCapped(response as never, FILE_MOST);
                return bytes ? new TextDecoder().decode(bytes) : undefined;
            } catch {
                return undefined;
            }
        }
    };
}

const createdIssue = z.object({ html_url: z.string().url().optional(), web_url: z.string().url().optional() });

/** File an issue on a GitLab or Gitea repository and return its address. */
export async function createForgeIssue(forge: Forge, path: string, title: string, body: string): Promise<string> {
    const gitlab = forge.kind === "gitlab";
    const { data } = await read(
        forge,
        `${gitlab ? project(path) : repo(path)}/issues`,
        createdIssue,
        gitlab ? { title, description: body } : { title, body }
    );
    const url = data.web_url ?? data.html_url;
    if (!url) throw unreadable(forge, 201);
    return url;
}
