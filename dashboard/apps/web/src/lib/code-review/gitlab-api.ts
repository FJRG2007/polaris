/**
 * gitlab.com's v4 REST API, as the person who linked a GitLab account
 * (docs.gitlab.com/api): their projects, a project's webhooks, a merge
 * request's diff, and a note on it.
 *
 * Every answer is read through a schema; a shape GitLab did not promise is an
 * error, never a guess. Self-managed GitLab is not reached: the linked token is
 * a gitlab.com one (`code-host.ts` draws the same line).
 *
 * Server-only.
 */

import { z } from "zod";
import { listConnections, readCredential } from "@/lib/connections/store";

export const GITLAB_API = "https://gitlab.com/api/v4";

/** How long one call may take before it counts as GitLab not answering. */
const TIMEOUT_MS = 15_000;

/** Raised for any answer that is not the one asked for. The message names the
 *  status, never the token. */
export class GitlabApiError extends Error {
    public constructor(
        message: string,
        public readonly status: number | null
    ) {
        super(message);
        this.name = "GitlabApiError";
    }
}

/** The token of this person's linked GitLab account, or null when there is none. */
export async function gitlabTokenForUser(userId: string): Promise<string | null> {
    const links = await listConnections(userId, "gitlab");
    for (const link of links) {
        if (link.method === "manual") continue;
        const credential = await readCredential(link.id).catch(() => null);
        // A token for a GitLab somebody runs themselves is never sent to gitlab.com.
        if (credential?.instance) continue;
        const token = credential?.token ?? credential?.accessToken;
        if (token) return token;
    }
    return null;
}

async function call(token: string, path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(`${GITLAB_API}${path}`, {
            ...init,
            headers: {
                "PRIVATE-TOKEN": token,
                Accept: "application/json",
                ...(init.body ? { "Content-Type": "application/json" } : {}),
                ...init.headers
            },
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch {
        throw new GitlabApiError("gitlab.com could not be reached.", null);
    }
    if (!response.ok)
        throw new GitlabApiError(`gitlab.com answered ${response.status}.`, response.status);
    return response;
}

async function read<S extends z.ZodType>(response: Response, schema: S): Promise<z.output<S>> {
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
        throw new GitlabApiError(
            "gitlab.com sent an answer that could not be read.",
            response.status
        );
    return parsed.data;
}

const projectSchema = z.object({
    id: z.number().int().positive(),
    path_with_namespace: z.string().min(1),
    visibility: z.string().default("private"),
    default_branch: z.string().nullable().optional()
});

export interface GitlabProject {
    id: number;
    fullName: string;
    private: boolean;
}

/** The longest page asked for at once. */
export const GITLAB_PAGE_SIZE = 20;

/**
 * One page of the projects this account maintains, matching `search` when it
 * is given, most recently active first. GitLab searches and pages on its side;
 * `next` is its own next-page number, or null on the last page.
 *
 * Maintainer, because adding the webhook a review needs is a maintainer's call.
 */
export async function listGitlabProjects(
    token: string,
    options: { search: string; page: number }
): Promise<{ projects: GitlabProject[]; next: number | null }> {
    const params = new URLSearchParams({
        membership: "true",
        min_access_level: "40",
        simple: "true",
        archived: "false",
        order_by: "last_activity_at",
        per_page: String(GITLAB_PAGE_SIZE),
        page: String(options.page)
    });
    if (options.search) params.set("search", options.search);
    const response = await call(token, `/projects?${params.toString()}`);
    const rows = await read(response, z.array(projectSchema));
    const next = Number.parseInt(response.headers.get("x-next-page") ?? "", 10);
    return {
        projects: rows.map((row) => ({
            id: row.id,
            fullName: row.path_with_namespace,
            private: row.visibility !== "public"
        })),
        next: Number.isInteger(next) && next > options.page ? next : null
    };
}

/** One project, read as this account: whether it can still be reached, and its path now. */
export async function readGitlabProject(token: string, projectId: number): Promise<GitlabProject> {
    const row = await read(await call(token, `/projects/${projectId}`), projectSchema);
    return { id: row.id, fullName: row.path_with_namespace, private: row.visibility !== "public" };
}

/**
 * Add the webhook reviews arrive through: merge request events only, TLS
 * verified, with `secret` sent back on every delivery. Returns GitLab's id for
 * it, to take it out again.
 */
export async function addGitlabHook(
    token: string,
    projectId: number,
    hook: { url: string; secret: string }
): Promise<number> {
    const response = await call(token, `/projects/${projectId}/hooks`, {
        method: "POST",
        body: JSON.stringify({
            url: hook.url,
            token: hook.secret,
            merge_requests_events: true,
            push_events: false,
            enable_ssl_verification: true
        })
    });
    return (await read(response, z.object({ id: z.number().int().positive() }))).id;
}

/** Take a webhook out. One already gone is not an error. */
export async function removeGitlabHook(
    token: string,
    projectId: number,
    hookId: number
): Promise<void> {
    try {
        await call(token, `/projects/${projectId}/hooks/${hookId}`, { method: "DELETE" });
    } catch (error) {
        if (error instanceof GitlabApiError && error.status === 404) return;
        throw error;
    }
}

const changeSchema = z.object({
    old_path: z.string(),
    new_path: z.string(),
    new_file: z.boolean().default(false),
    deleted_file: z.boolean().default(false),
    renamed_file: z.boolean().default(false),
    diff: z.string().default("")
});

export interface GitlabChange {
    path: string;
    /** The path before a rename; absent when it did not change. */
    oldPath?: string;
    status: "added" | "removed" | "renamed" | "modified";
    diff: string;
    additions: number;
    deletions: number;
}

/** The lines a unified diff adds and removes, not counting its headers. Pure. */
export function diffLineCounts(diff: string): { additions: number; deletions: number } {
    let additions = 0;
    let deletions = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+++") || line.startsWith("---")) continue;
        if (line.startsWith("+")) additions += 1;
        else if (line.startsWith("-")) deletions += 1;
    }
    return { additions, deletions };
}

function toChange(row: z.infer<typeof changeSchema>): GitlabChange {
    return {
        path: row.new_path || row.old_path,
        ...(row.old_path && row.old_path !== row.new_path ? { oldPath: row.old_path } : {}),
        status: row.new_file
            ? "added"
            : row.deleted_file
              ? "removed"
              : row.renamed_file
                ? "renamed"
                : "modified",
        diff: row.diff,
        ...diffLineCounts(row.diff)
    };
}

/** A merge request's diff against its target. `truncated` when GitLab cut it short. */
export async function gitlabMergeRequestChanges(
    token: string,
    projectId: number,
    iid: number
): Promise<{ changes: GitlabChange[]; truncated: boolean }> {
    const response = await call(token, `/projects/${projectId}/merge_requests/${iid}/changes`);
    const body = await read(
        response,
        z.object({
            changes: z.array(changeSchema).default([]),
            overflow: z.boolean().default(false)
        })
    );
    return { changes: body.changes.map(toChange), truncated: body.overflow };
}

/** What a push changed, from the commit before it to the one after. */
export async function gitlabCompare(
    token: string,
    projectId: number,
    from: string,
    to: string
): Promise<{ changes: GitlabChange[]; truncated: boolean }> {
    const params = new URLSearchParams({ from, to, straight: "true" });
    const response = await call(
        token,
        `/projects/${projectId}/repository/compare?${params.toString()}`
    );
    const body = await read(
        response,
        z.object({
            diffs: z.array(changeSchema).default([]),
            compare_timeout: z.boolean().default(false)
        })
    );
    return { changes: body.diffs.map(toChange), truncated: body.compare_timeout };
}

/** The longest note GitLab takes, with room to spare. */
const NOTE_MAX = 900_000;

/** Post a note on a merge request, as the linked account. */
export async function postGitlabNote(
    token: string,
    projectId: number,
    iid: number,
    body: string
): Promise<void> {
    await call(token, `/projects/${projectId}/merge_requests/${iid}/notes`, {
        method: "POST",
        body: JSON.stringify({ body: body.slice(0, NOTE_MAX) })
    });
}

/** Who a token speaks for, before it is linked. */
export async function readGitlabAccount(
    token: string
): Promise<{ id: string; username: string; avatarUrl: string | null }> {
    const user = await read(
        await call(token, "/user"),
        z.object({
            id: z.number().int(),
            username: z.string().min(1),
            avatar_url: z.string().nullable().optional()
        })
    );
    return { id: String(user.id), username: user.username, avatarUrl: user.avatar_url ?? null };
}

const sha = z.string().regex(/^[0-9a-f]{40,64}$/);

/** The three commits a diff comment is anchored to. GitLab fills them shortly
 *  after a merge request is opened or pushed to, so they can be absent. */
export async function gitlabDiffRefs(
    token: string,
    projectId: number,
    iid: number
): Promise<{ baseSha: string; startSha: string; headSha: string } | null> {
    const body = await read(
        await call(token, `/projects/${projectId}/merge_requests/${iid}`),
        z.object({
            diff_refs: z.object({ base_sha: sha, start_sha: sha, head_sha: sha }).nullish()
        })
    );
    const refs = body.diff_refs;
    return refs
        ? { baseSha: refs.base_sha, startSha: refs.start_sha, headSha: refs.head_sha }
        : null;
}

/** The common ancestor of two commits. */
export async function gitlabMergeBase(
    token: string,
    projectId: number,
    refs: readonly [string, string]
): Promise<string> {
    const params = new URLSearchParams();
    for (const ref of refs) params.append("refs[]", ref);
    const response = await call(
        token,
        `/projects/${projectId}/repository/merge_base?${params.toString()}`
    );
    return (await read(response, z.object({ id: z.string() }))).id;
}

/** The largest file read to prove a finding against. */
const FILE_MOST = 2_000_000;

/** A file's text at a commit, or null when it cannot be read. */
export async function gitlabFile(
    token: string,
    projectId: number,
    path: string,
    ref: string
): Promise<string | null> {
    try {
        const response = await call(
            token,
            `/projects/${projectId}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`
        );
        const text = await response.text();
        return text.length > FILE_MOST ? null : text;
    } catch {
        return null;
    }
}

const noteSchema = z.object({
    id: z.number().int(),
    body: z.string().default(""),
    system: z.boolean().default(false),
    resolvable: z.boolean().default(false),
    resolved: z.boolean().default(false),
    author: z.object({ id: z.number().int(), username: z.string() }),
    position: z.object({ new_path: z.string().nullish(), old_path: z.string().nullish() }).nullish()
});

const discussionSchema = z.object({ id: z.string(), notes: z.array(noteSchema).default([]) });

export type GitlabDiscussion = z.infer<typeof discussionSchema>;

/** The most pages of discussions one review reads. */
const DISCUSSION_PAGES = 10;

export async function gitlabDiscussions(
    token: string,
    projectId: number,
    iid: number
): Promise<GitlabDiscussion[]> {
    const all: GitlabDiscussion[] = [];
    let page = 1;
    for (let at = 0; at < DISCUSSION_PAGES; at += 1) {
        const response = await call(
            token,
            `/projects/${projectId}/merge_requests/${iid}/discussions?per_page=100&page=${page}`
        );
        all.push(...(await read(response, z.array(discussionSchema))));
        const next = Number.parseInt(response.headers.get("x-next-page") ?? "", 10);
        if (!Number.isInteger(next) || next <= page) break;
        page = next;
    }
    return all;
}

/** A thread on one line of the diff. */
export async function createGitlabDiscussion(
    token: string,
    projectId: number,
    iid: number,
    body: string,
    position: Record<string, string | number>
): Promise<void> {
    await call(token, `/projects/${projectId}/merge_requests/${iid}/discussions`, {
        method: "POST",
        body: JSON.stringify({ body: body.slice(0, NOTE_MAX), position })
    });
}

export async function replyGitlabDiscussion(
    token: string,
    projectId: number,
    iid: number,
    discussionId: string,
    body: string
): Promise<void> {
    await call(
        token,
        `/projects/${projectId}/merge_requests/${iid}/discussions/${encodeURIComponent(discussionId)}/notes`,
        { method: "POST", body: JSON.stringify({ body }) }
    );
}

export async function resolveGitlabDiscussion(
    token: string,
    projectId: number,
    iid: number,
    discussionId: string
): Promise<void> {
    await call(
        token,
        `/projects/${projectId}/merge_requests/${iid}/discussions/${encodeURIComponent(discussionId)}`,
        { method: "PUT", body: JSON.stringify({ resolved: true }) }
    );
}

/** GitLab's Developer role, the least that can push to a project. */
const DEVELOPER = 30;

/** Whether an account can write to a project, its groups included. Access that
 *  cannot be read counts as none. */
export async function gitlabCanWrite(
    token: string,
    projectId: number,
    accountId: number
): Promise<boolean> {
    try {
        const response = await call(token, `/projects/${projectId}/members/all/${accountId}`);
        const member = await read(response, z.object({ access_level: z.number() }));
        return member.access_level >= DEVELOPER;
    } catch {
        return false;
    }
}

/** Whether somebody `canWrite` accepts gave a note a thumbs down: on a public
 *  project anybody may leave one. */
export async function gitlabNoteRejected(
    token: string,
    projectId: number,
    iid: number,
    noteId: number,
    canWrite: (accountId: number) => Promise<boolean>
): Promise<boolean> {
    const response = await call(
        token,
        `/projects/${projectId}/merge_requests/${iid}/notes/${noteId}/award_emoji?per_page=100`
    );
    const awards = await read(
        response,
        z.array(z.object({ name: z.string(), user: z.object({ id: z.number().int() }).nullish() }))
    );
    for (const award of awards)
        if (award.name === "thumbsdown" && award.user && (await canWrite(award.user.id)))
            return true;
    return false;
}

export type GitlabStatusState = "pending" | "running" | "success" | "failed" | "canceled";

/** GitLab takes at most this much in a status's description and link. */
const STATUS_TEXT_MAX = 255;

export async function setGitlabStatus(
    token: string,
    projectId: number,
    commit: string,
    status: { state: GitlabStatusState; description: string; targetUrl?: string | null }
): Promise<void> {
    await call(token, `/projects/${projectId}/statuses/${encodeURIComponent(commit)}`, {
        method: "POST",
        body: JSON.stringify({
            state: status.state,
            name: "polaris-agent",
            description: status.description.slice(0, STATUS_TEXT_MAX),
            ...(status.targetUrl && status.targetUrl.length <= STATUS_TEXT_MAX
                ? { target_url: status.targetUrl }
                : {})
        })
    });
}
