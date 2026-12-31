/**
 * The handful of calls Polaris makes to a forge, spoken in each forge's own API.
 * Every answer is read through a schema, a redirect is never followed (it would
 * carry the token somewhere else), and an error names the status, never the
 * token.
 *
 * The address of a self-hosted forge is typed by someone who already manages
 * this Polaris, so a private one is allowed.
 *
 * Server-only.
 */

import { z } from "zod";
import type { ForgeKind } from "@polaris/core";

const TIMEOUT_MS = 15_000;
const WORKFLOW_DIR = ".github/workflows";
/** The most workflow files read from one repository. */
const WORKFLOW_MAX = 30;
export const PAGE_SIZE = 30;

export class ForgeError extends Error {
    public constructor(
        message: string,
        public readonly status: number | null
    ) {
        super(message);
        this.name = "ForgeError";
    }
}

export interface ForgeAuth {
    readonly kind: ForgeKind;
    readonly baseUrl: string;
    readonly token: string;
    /** The account's login; on Bitbucket, the workspace. */
    readonly login: string;
}

export interface ForgeRepo {
    readonly fullName: string;
    readonly defaultBranch: string;
    readonly private: boolean;
}

export interface ForgePullRequest {
    readonly baseBranch: string;
    readonly headBranch: string;
    readonly sha: string;
    readonly fork: boolean;
    readonly draft: boolean;
}

export type ForgeStatus = "pending" | "success" | "failed";

function apiRoot(auth: ForgeAuth): string {
    const { kind, baseUrl } = auth;
    if (kind === "gitlab") return `${baseUrl}/api/v4`;
    if (kind === "bitbucket") return "https://api.bitbucket.org/2.0";
    if (kind === "gitea" || kind === "forgejo") return `${baseUrl}/api/v1`;
    return baseUrl === "https://github.com" ? "https://api.github.com" : `${baseUrl}/api/v3`;
}

function authHeaders(auth: ForgeAuth): Record<string, string> {
    if (auth.kind === "gitlab") return { "PRIVATE-TOKEN": auth.token };
    if (auth.kind === "gitea" || auth.kind === "forgejo")
        return { Authorization: `token ${auth.token}` };
    return { Authorization: `Bearer ${auth.token}` };
}

/** The header git sends to clone, as the value after `Basic `. */
export function cloneCredential(auth: ForgeAuth): string {
    const user = {
        github: "x-access-token",
        gitlab: "oauth2",
        gitea: auth.login,
        forgejo: auth.login,
        bitbucket: "x-token-auth"
    }[auth.kind];
    return Buffer.from(`${user}:${auth.token}`, "utf8").toString("base64");
}

async function call(
    auth: ForgeAuth,
    path: string,
    init: { method?: string; body?: unknown; accept?: string } = {}
): Promise<Response> {
    const host = new URL(auth.baseUrl).host;
    let response: Response;
    try {
        response = await fetch(`${apiRoot(auth)}${path}`, {
            method: init.method ?? "GET",
            headers: {
                ...authHeaders(auth),
                Accept: init.accept ?? "application/json",
                "User-Agent": "polaris",
                ...(init.body === undefined ? {} : { "Content-Type": "application/json" })
            },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
            redirect: "error",
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch {
        throw new ForgeError(`${host} could not be reached.`, null);
    }
    if (!response.ok) throw new ForgeError(`${host} answered ${response.status}.`, response.status);
    return response;
}

async function read<S extends z.ZodType>(
    auth: ForgeAuth,
    path: string,
    schema: S,
    init?: Parameters<typeof call>[2]
): Promise<z.output<S>> {
    const response = await call(auth, path, init);
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
        throw new ForgeError("The forge sent an answer that could not be read.", response.status);
    return parsed.data;
}

/** A repository path in the form each API wants it. */
function repoPath(auth: ForgeAuth, repo: string): string {
    if (auth.kind === "gitlab") return `/projects/${encodeURIComponent(repo)}`;
    const parts = repo.split("/").map(encodeURIComponent).join("/");
    return auth.kind === "bitbucket" ? `/repositories/${parts}` : `/repos/${parts}`;
}

const id = z.union([z.number(), z.string()]).transform(String);

const hubRepo = z.object({
    full_name: z.string(),
    default_branch: z.string().nullish(),
    private: z.boolean().optional()
});
const labRepo = z.object({
    path_with_namespace: z.string(),
    default_branch: z.string().nullish(),
    visibility: z.string().optional()
});
const bitRepo = z.object({
    full_name: z.string(),
    mainbranch: z.object({ name: z.string() }).nullish(),
    is_private: z.boolean().optional()
});

const fromHub = (repo: z.infer<typeof hubRepo>): ForgeRepo => ({
    fullName: repo.full_name,
    defaultBranch: repo.default_branch || "main",
    private: repo.private !== false
});
const fromLab = (repo: z.infer<typeof labRepo>): ForgeRepo => ({
    fullName: repo.path_with_namespace,
    defaultBranch: repo.default_branch || "main",
    private: repo.visibility !== "public"
});
const fromBit = (repo: z.infer<typeof bitRepo>): ForgeRepo => ({
    fullName: repo.full_name,
    defaultBranch: repo.mainbranch?.name || "main",
    private: repo.is_private !== false
});

/** Who the token is. On Bitbucket the token is checked against the workspace. */
export async function whoami(auth: ForgeAuth): Promise<string> {
    if (auth.kind === "bitbucket") {
        const path = `/repositories/${encodeURIComponent(auth.login)}?pagelen=1`;
        await read(auth, path, z.object({ values: z.array(z.unknown()) }));
        return auth.login;
    }
    if (auth.kind === "gitlab")
        return (await read(auth, "/user", z.object({ username: z.string() }))).username;
    return (await read(auth, "/user", z.object({ login: z.string() }))).login;
}

/** One page of the repositories the token reaches, filtered by the forge. */
export async function listRepos(auth: ForgeAuth, search: string): Promise<ForgeRepo[]> {
    const q = search.trim();
    const term = encodeURIComponent(q);
    if (auth.kind === "gitlab") {
        const path = `/projects?membership=true&simple=true&min_access_level=40&order_by=last_activity_at&per_page=${PAGE_SIZE}${q ? `&search=${term}&search_namespaces=true` : ""}`;
        return (await read(auth, path, z.array(labRepo))).map(fromLab);
    }
    if (auth.kind === "bitbucket") {
        const filter = q ? `&q=${encodeURIComponent(`name~"${q.replace(/["\\]/g, "")}"`)}` : "";
        const path = `/repositories/${encodeURIComponent(auth.login)}?pagelen=${PAGE_SIZE}&sort=-updated_on${filter}`;
        const page = await read(auth, path, z.object({ values: z.array(bitRepo) }));
        return page.values.map(fromBit);
    }
    if (auth.kind === "github") {
        // GitHub cannot search "the repositories I reach", so a search is over
        // the most recently used ones plus an exact owner/name.
        const path = "/user/repos?sort=pushed&per_page=100";
        const found = (await read(auth, path, z.array(hubRepo))).map(fromHub);
        const matching = found.filter((repo) =>
            repo.fullName.toLowerCase().includes(q.toLowerCase())
        );
        if (matching.length === 0 && /^[\w.-]+\/[\w.-]+$/.test(q))
            return [await readRepo(auth, q)];
        return matching.slice(0, PAGE_SIZE);
    }
    const path = `/repos/search?limit=${PAGE_SIZE}&sort=updated&order=desc&q=${term}`;
    const page = await read(auth, path, z.object({ data: z.array(hubRepo) }));
    return page.data.map(fromHub);
}

export async function readRepo(auth: ForgeAuth, repo: string): Promise<ForgeRepo> {
    const path = repoPath(auth, repo);
    if (auth.kind === "gitlab") return fromLab(await read(auth, path, labRepo));
    if (auth.kind === "bitbucket") return fromBit(await read(auth, path, bitRepo));
    return fromHub(await read(auth, path, hubRepo));
}

/** Ask the forge to deliver this repository's events. Returns the hook's id. */
export async function createHook(
    auth: ForgeAuth,
    repo: string,
    url: string,
    secret: string
): Promise<string> {
    const base = repoPath(auth, repo);
    if (auth.kind === "gitlab") {
        const body = {
            url,
            token: secret,
            push_events: true,
            tag_push_events: true,
            merge_requests_events: true,
            note_events: true,
            enable_ssl_verification: true
        };
        const made = await read(auth, `${base}/hooks`, z.object({ id }), { method: "POST", body });
        return made.id;
    }
    if (auth.kind === "bitbucket") {
        const events = [
            "repo:push",
            "pullrequest:created",
            "pullrequest:updated",
            "pullrequest:fulfilled",
            "pullrequest:rejected",
            "pullrequest:comment_created"
        ];
        const body = { description: "Polaris", url, secret, active: true, events };
        const made = await read(auth, `${base}/hooks`, z.object({ uuid: z.string() }), {
            method: "POST",
            body
        });
        return made.uuid;
    }
    const hub = auth.kind === "github";
    const body = {
        type: hub ? undefined : "gitea",
        name: hub ? "web" : undefined,
        active: true,
        branch_filter: hub ? undefined : "*",
        events: hub
            ? ["push", "pull_request", "issue_comment", "merge_group"]
            : [
                  "push",
                  "create",
                  "pull_request",
                  "pull_request_sync",
                  "pull_request_label",
                  "issue_comment",
                  "pull_request_comment"
              ],
        config: { url, secret, content_type: "json" }
    };
    return (await read(auth, `${base}/hooks`, z.object({ id }), { method: "POST", body })).id;
}

export async function deleteHook(auth: ForgeAuth, repo: string, hook: string): Promise<void> {
    await call(auth, `${repoPath(auth, repo)}/hooks/${encodeURIComponent(hook)}`, {
        method: "DELETE"
    });
}

export async function branchSha(auth: ForgeAuth, repo: string, branch: string): Promise<string> {
    const base = repoPath(auth, repo);
    const name = encodeURIComponent(branch);
    if (auth.kind === "gitlab") {
        const schema = z.object({ commit: z.object({ id: z.string() }) });
        return (await read(auth, `${base}/repository/branches/${name}`, schema)).commit.id;
    }
    if (auth.kind === "bitbucket") {
        const schema = z.object({ target: z.object({ hash: z.string() }) });
        return (await read(auth, `${base}/refs/branches/${name}`, schema)).target.hash;
    }
    const schema = z.object({
        commit: z.object({ sha: z.string().optional(), id: z.string().optional() })
    });
    const { commit } = await read(auth, `${base}/branches/${name}`, schema);
    const sha = commit.sha ?? commit.id;
    if (!sha) throw new ForgeError("The forge named no commit for that branch.", null);
    return sha;
}

export async function readPull(
    auth: ForgeAuth,
    repo: string,
    number: number
): Promise<ForgePullRequest> {
    const base = repoPath(auth, repo);
    if (auth.kind === "gitlab") {
        const schema = z.object({
            sha: z.string(),
            draft: z.boolean().optional(),
            source_branch: z.string(),
            target_branch: z.string(),
            source_project_id: id,
            target_project_id: id
        });
        const mr = await read(auth, `${base}/merge_requests/${number}`, schema);
        return {
            sha: mr.sha,
            draft: mr.draft === true,
            baseBranch: mr.target_branch,
            headBranch: mr.source_branch,
            fork: mr.source_project_id !== mr.target_project_id
        };
    }
    if (auth.kind === "bitbucket") {
        const side = z.object({
            branch: z.object({ name: z.string() }),
            commit: z.object({ hash: z.string() }),
            repository: z.object({ full_name: z.string() }).nullable()
        });
        const schema = z.object({
            draft: z.boolean().optional(),
            source: side,
            destination: side
        });
        const pull = await read(auth, `${base}/pullrequests/${number}`, schema);
        return {
            sha: pull.source.commit.hash,
            draft: pull.draft === true,
            baseBranch: pull.destination.branch.name,
            headBranch: pull.source.branch.name,
            fork: pull.source.repository?.full_name !== pull.destination.repository?.full_name
        };
    }
    const side = z.object({
        ref: z.string(),
        sha: z.string(),
        repo: z.object({ full_name: z.string() }).nullable()
    });
    const schema = z.object({ draft: z.boolean().optional(), base: side, head: side });
    const pull = await read(auth, `${base}/pulls/${number}`, schema);
    return {
        sha: pull.head.sha,
        draft: pull.draft === true,
        baseBranch: pull.base.ref,
        headBranch: pull.head.ref,
        fork: pull.head.repo?.full_name !== pull.base.repo?.full_name
    };
}

/** The files a pull request changes, or null when there are too many to list. */
export async function pullFiles(
    auth: ForgeAuth,
    repo: string,
    number: number
): Promise<string[] | null> {
    const base = repoPath(auth, repo);
    const limit = 100;
    let files: string[];
    if (auth.kind === "gitlab") {
        const schema = z.array(z.object({ old_path: z.string(), new_path: z.string() }));
        const path = `${base}/merge_requests/${number}/diffs?per_page=${limit}`;
        const found = await read(auth, path, schema);
        if (found.length >= limit) return null;
        files = found.flatMap((file) => [file.old_path, file.new_path]);
    } else if (auth.kind === "bitbucket") {
        const side = z.object({ path: z.string() }).nullish();
        const schema = z.object({
            next: z.string().optional(),
            values: z.array(z.object({ old: side, new: side }))
        });
        const path = `${base}/pullrequests/${number}/diffstat?pagelen=${limit}`;
        const page = await read(auth, path, schema);
        if (page.next) return null;
        files = page.values.flatMap((file) =>
            [file.old?.path, file.new?.path].filter((name): name is string => Boolean(name))
        );
    } else {
        // Gitea caps a page below 100 by default, so both parameters are sent and
        // a full default page counts as "more".
        const schema = z.array(z.object({ filename: z.string() }));
        const path = `${base}/pulls/${number}/files?per_page=${limit}&limit=${limit}`;
        const found = await read(auth, path, schema);
        if (found.length >= (auth.kind === "github" ? limit : 50)) return null;
        files = found.map((file) => file.filename);
    }
    return [...new Set(files)];
}

/** Whether this person may push to the repository. Anything unsure is no. */
export async function canWrite(
    auth: ForgeAuth,
    repo: string,
    actor: { id: string; name: string }
): Promise<boolean> {
    try {
        const base = repoPath(auth, repo);
        if (auth.kind === "gitlab") {
            const path = `${base}/members/all/${encodeURIComponent(actor.id)}`;
            const member = await read(auth, path, z.object({ access_level: z.number() }));
            return member.access_level >= 30;
        }
        if (auth.kind === "bitbucket") {
            const [workspace = "", slug = ""] = repo.split("/").map(encodeURIComponent);
            const q = encodeURIComponent(`user.uuid="${actor.id.replace(/["\\]/g, "")}"`);
            const path = `/workspaces/${workspace}/permissions/repositories/${slug}?q=${q}`;
            const schema = z.object({ values: z.array(z.object({ permission: z.string() })) });
            const page = await read(auth, path, schema);
            return page.values.some((row) => row.permission === "write" || row.permission === "admin");
        }
        const path = `${base}/collaborators/${encodeURIComponent(actor.name)}/permission`;
        const found = await read(auth, path, z.object({ permission: z.string() }));
        return ["admin", "write", "maintain", "owner"].includes(found.permission);
    } catch {
        return false;
    }
}

/** Put the run's outcome on the commit, where the forge shows it. */
export async function setStatus(
    auth: ForgeAuth,
    repo: string,
    sha: string,
    input: { status: ForgeStatus; context: string; url: string; description: string }
): Promise<void> {
    const base = repoPath(auth, repo);
    const commit = encodeURIComponent(sha);
    const { status, context, url, description } = input;
    if (auth.kind === "gitlab") {
        const state = status === "failed" ? "failed" : status === "success" ? "success" : "running";
        const body = { state, name: context, target_url: url, description };
        await call(auth, `${base}/statuses/${commit}`, { method: "POST", body });
        return;
    }
    if (auth.kind === "bitbucket") {
        const state = { pending: "INPROGRESS", success: "SUCCESSFUL", failed: "FAILED" }[status];
        const body = { state, key: context.slice(0, 40), name: context, url, description };
        await call(auth, `${base}/commit/${commit}/statuses/build`, { method: "POST", body });
        return;
    }
    const state = status === "failed" ? "failure" : status;
    const body = { state, context, target_url: url, description };
    await call(auth, `${base}/statuses/${commit}`, { method: "POST", body });
}

/** The GitHub Actions workflow files at a ref, as text. */
export async function readWorkflows(
    auth: ForgeAuth,
    repo: string,
    ref: string
): Promise<{ file: string; text: string }[]> {
    const base = repoPath(auth, repo);
    const at = encodeURIComponent(ref);
    const isWorkflow = (name: string): boolean => /^[\w. -]+\.ya?ml$/.test(name);
    let names: string[];
    try {
        if (auth.kind === "gitlab") {
            const path = `${base}/repository/tree?path=${encodeURIComponent(WORKFLOW_DIR)}&ref=${at}&per_page=100`;
            names = (await read(auth, path, z.array(z.object({ name: z.string() })))).map(
                (entry) => entry.name
            );
        } else if (auth.kind === "bitbucket") {
            const path = `${base}/src/${at}/${WORKFLOW_DIR}/?pagelen=100`;
            const schema = z.object({ values: z.array(z.object({ path: z.string() })) });
            names = (await read(auth, path, schema)).values.map(
                (entry) => entry.path.split("/").pop() ?? ""
            );
        } else {
            const path = `${base}/contents/${WORKFLOW_DIR}?ref=${at}`;
            names = (await read(auth, path, z.array(z.object({ name: z.string() })))).map(
                (entry) => entry.name
            );
        }
    } catch (caught) {
        // No directory is a repository with no workflows, not a failure.
        if (caught instanceof ForgeError && caught.status === 404) return [];
        throw caught;
    }
    const files = names.filter(isWorkflow).slice(0, WORKFLOW_MAX);
    return Promise.all(
        files.map(async (file) => {
            const path = `${WORKFLOW_DIR}/${file}`;
            if (auth.kind === "gitlab") {
                const url = `${base}/repository/files/${encodeURIComponent(path)}/raw?ref=${at}`;
                return { file, text: await (await call(auth, url)).text() };
            }
            const encoded = path.split("/").map(encodeURIComponent).join("/");
            if (auth.kind === "bitbucket") {
                return { file, text: await (await call(auth, `${base}/src/${at}/${encoded}`)).text() };
            }
            const found = await read(
                auth,
                `${base}/contents/${encoded}?ref=${at}`,
                z.object({ content: z.string() })
            );
            return { file, text: Buffer.from(found.content, "base64").toString("utf8") };
        })
    );
}
