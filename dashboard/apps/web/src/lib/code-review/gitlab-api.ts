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
