/**
 * The rest of what GitHub holds about a repository's Actions: annotations,
 * artifacts, caches, waiting approvals, branches and environments, and the
 * writes that go with them. The repository is resolved by the caller from the
 * owner's own, and every id is a number by the time it is here.
 */

import { z } from "zod";
import { github } from "./ci-repos";
import { recordAudit } from "@/lib/audit-service";
import { forgetReads, read, shaped, workflowFile, type Read, type Repo, type RunView } from "./actions-api";

const text = z.string().nullish();

export interface Annotation {
    level: string;
    path: string;
    line: number;
    title: string | null;
    message: string;
}

/** A job's id is its check run's id. */
export async function listAnnotations(repo: Repo, jobId: number): Promise<Read<Annotation[]>> {
    return shaped(
        await read(repo, `/check-runs/${jobId}/annotations?per_page=50`, 60_000),
        z.array(
            z.object({ annotation_level: text, path: z.string(), start_line: z.number(), title: text, message: text })
        ),
        (body) =>
            body.map((entry) => ({
                level: entry.annotation_level ?? "notice",
                path: entry.path,
                line: entry.start_line,
                title: entry.title ?? null,
                message: entry.message ?? ""
            }))
    );
}

export interface Artifact {
    id: number;
    name: string;
    size: number;
    expired: boolean;
    expiresAt: string | null;
}

export async function listArtifacts(repo: Repo, runId: number): Promise<Read<Artifact[]>> {
    return shaped(
        await read(repo, `/actions/runs/${runId}/artifacts?per_page=100`, 10_000),
        z.object({
            artifacts: z.array(
                z.object({
                    id: z.number(),
                    name: z.string(),
                    size_in_bytes: z.number(),
                    expired: z.boolean(),
                    expires_at: text
                })
            )
        }),
        (body) =>
            body.artifacts.map((entry) => ({
                id: entry.id,
                name: entry.name,
                size: entry.size_in_bytes,
                expired: entry.expired,
                expiresAt: entry.expires_at ?? null
            }))
    );
}

export const CACHE_SORTS = ["last_accessed_at", "created_at", "size_in_bytes"] as const;
export type CacheSort = (typeof CACHE_SORTS)[number];

export interface Cache {
    id: number;
    key: string;
    ref: string;
    size: number;
    createdAt: string;
    usedAt: string;
}

export interface CacheList {
    caches: Cache[];
    next: number | null;
    /** Every cache of the repository together, or null when GitHub did not say. */
    usage: { size: number; count: number } | null;
}

export async function listCaches(
    repo: Repo,
    sort: CacheSort,
    direction: "asc" | "desc",
    page = 1
): Promise<Read<CacheList>> {
    const [list, usage] = await Promise.all([
        read(repo, `/actions/caches?per_page=100&sort=${sort}&direction=${direction}&page=${page}`, 10_000),
        read(repo, "/actions/cache/usage", 10_000)
    ]);
    const used = shaped(
        usage,
        z.object({ active_caches_size_in_bytes: z.number(), active_caches_count: z.number() }),
        (body) => ({ size: body.active_caches_size_in_bytes, count: body.active_caches_count })
    );
    return shaped(
        list,
        z.object({
            actions_caches: z.array(
                z.object({
                    id: z.number(),
                    key: z.string(),
                    ref: z.string(),
                    size_in_bytes: z.number(),
                    created_at: z.string(),
                    last_accessed_at: z.string()
                })
            )
        }),
        (body, next) => ({
            next,
            usage: used.data ?? null,
            caches: body.actions_caches.map((entry) => ({
                id: entry.id,
                key: entry.key,
                ref: entry.ref,
                size: entry.size_in_bytes,
                createdAt: entry.created_at,
                usedAt: entry.last_accessed_at
            }))
        })
    );
}

export interface PendingDeployment {
    environmentId: number;
    environment: string;
    /** Whether GitHub would take an answer from the connection Polaris uses. */
    canApprove: boolean;
}

export async function listPendingDeployments(repo: Repo, runId: number): Promise<Read<PendingDeployment[]>> {
    return shaped(
        await read(repo, `/actions/runs/${runId}/pending_deployments`, 5_000),
        z.array(
            z.object({
                environment: z.object({ id: z.number(), name: z.string() }),
                current_user_can_approve: z.boolean()
            })
        ),
        (body) =>
            body.map((entry) => ({
                environmentId: entry.environment.id,
                environment: entry.environment.name,
                canApprove: entry.current_user_can_approve
            }))
    );
}

export async function listBranches(repo: Repo): Promise<{ branches: string[]; main: string | null }> {
    const [list, info] = await Promise.all([
        read(repo, "/branches?per_page=100", 60_000),
        // The repository itself has no path of its own to add.
        read(repo, "", 60_000)
    ]);
    const names = shaped(list, z.array(z.object({ name: z.string() })), (body) => body.map((entry) => entry.name));
    const main = shaped(info, z.object({ default_branch: z.string() }), (body) => body.default_branch);
    const branches = names.data ?? [];
    if (main.data && !branches.includes(main.data)) branches.unshift(main.data);
    return { branches, main: main.data ?? null };
}

export async function listEnvironments(repo: Repo): Promise<string[] | null> {
    const answer = shaped(
        await read(repo, "/environments?per_page=100", 60_000),
        z.object({ environments: z.array(z.object({ name: z.string() })).optional() }),
        (body) => (body.environments ?? []).map((entry) => entry.name)
    );
    return answer.data ?? null;
}

/**
 * The number of the run holding the concurrency slot a pending run waits for,
 * when it can be known: the file's group is made only of things a run says about
 * itself, and exactly one running run of the same workflow falls in it.
 */
export function holderOf(file: string, run: RunView, running: readonly RunView[]): number | null {
    const block = /^concurrency:[ \t]*(?:\r?\n[ \t]+(?:cancel-in-progress:.*\r?\n[ \t]+)?group:[ \t]*)?(.+)$/m.exec(file);
    const group = block?.[1]?.trim();
    if (!group) return null;
    const expressions = group.match(/\$\{\{.*?\}\}/g) ?? [];
    const known = /^\$\{\{\s*github\.(workflow|ref|ref_name|head_ref)\s*\}\}$/;
    if (expressions.some((part) => !known.test(part))) return null;
    const byRef = expressions.some((part) => /ref/.test(part));
    const holders = running.filter(
        (other) =>
            other.id !== run.id &&
            other.status === "in_progress" &&
            (!byRef ||
                (other.branch === run.branch &&
                    other.pullRequest === run.pullRequest &&
                    other.headRepo === run.headRepo))
    );
    return holders.length === 1 ? (holders[0]?.number ?? null) : null;
}

export async function waitingFor(repo: Repo, run: RunView, running: readonly RunView[]): Promise<number | null> {
    if (run.status !== "pending" || !run.path) return null;
    const file = await workflowFile(repo, run.path, run.sha);
    return file === null ? null : holderOf(file, run, running);
}

export type WriteResult = "done" | "refused" | "github";

/** One write about a repository, audited once GitHub has taken it. */
export async function write(
    actorId: string,
    repo: Repo,
    call: { method: "POST" | "PUT" | "DELETE"; path: string; body?: unknown },
    audit: { action: string; metadata: Record<string, string | number> }
): Promise<WriteResult> {
    let res: Response;
    try {
        res = await github(repo, call.path, {
            method: call.method,
            body: call.body === undefined ? undefined : JSON.stringify(call.body),
            signal: AbortSignal.timeout(15_000)
        });
    } catch {
        return "github";
    }
    if (!res.ok) return [403, 409, 422].includes(res.status) ? "refused" : "github";
    forgetReads(repo);
    await recordAudit({
        actorId,
        action: audit.action,
        targetType: "repository",
        targetId: `${repo.owner}/${repo.repo}`,
        metadata: audit.metadata
    });
    return "done";
}

/** "owner/repo" of the fork a run is waiting to be approved from, or null. */
export function forkAwaitingApproval(repo: Repo, run: RunView): string | null {
    if (run.conclusion !== "action_required" && run.status !== "action_required") return null;
    const own = `${repo.owner}/${repo.repo}`.toLowerCase();
    return run.headRepo && run.headRepo.toLowerCase() !== own ? run.headRepo : null;
}
