/**
 * What is inside a pull or merge request on the person's code hosts: its files,
 * what CI said about its last commit, and a comment on one line. Every call is
 * made with their own sign-in. Server-only.
 *
 * GitHub: docs.github.com/en/rest/pulls (files, review comments) and rest/checks.
 * GitLab: docs.gitlab.com/api/merge_requests and api/discussions.
 * Gitea: the server's own swagger (/pulls/{index}.diff, /pulls/{index}/reviews).
 */

import { z } from "zod";
import type * as shapes from "./shapes";
import { call } from "@/lib/forges/request";
import { readCapped } from "@/lib/safe-fetch";
import { IssueError, repoFor, type Repo } from "./provider";
import { PATCH_MOST, splitDiff, type ChangedFile } from "./patch";

const PAGES = 3;
const DIFF_MOST = 2 * 1024 * 1024;

export interface CheckRow {
    readonly name: string;
    readonly state: "passed" | "failed" | "running";
    /** Its page on the host or the CI, or empty. */
    readonly url: string;
}

const githubFiles = z.array(
    z.object({
        filename: z.string(),
        previous_filename: z.string().optional(),
        patch: z.string().optional()
    })
);
const gitlabFiles = z.array(
    z.object({ old_path: z.string(), new_path: z.string(), diff: z.string().default("") })
);

async function filesOf(
    repo: Repo,
    number: number
): Promise<{ files: ChangedFile[]; more: boolean }> {
    if (repo.forge?.kind === "gitea") {
        const response = await call(repo.forge, `${repo.root}/pulls/${number}.diff`);
        const bytes = await readCapped(response as never, DIFF_MOST);
        return bytes
            ? { files: splitDiff(new TextDecoder().decode(bytes)), more: false }
            : { files: [], more: true };
    }
    const files: ChangedFile[] = [];
    for (let page = 1; page <= PAGES; page += 1) {
        const size = `per_page=100&page=${page}`;
        const rows: ChangedFile[] =
            repo.source.host === "gitlab"
                ? (
                      await repo.ask(
                          `${repo.root}/merge_requests/${number}/diffs?${size}`,
                          gitlabFiles
                      )
                  ).map((row) => ({
                      path: row.new_path,
                      oldPath: row.old_path,
                      patch: row.diff.slice(0, PATCH_MOST)
                  }))
                : (await repo.ask(`${repo.root}/pulls/${number}/files?${size}`, githubFiles)).map(
                      (row) => ({
                          path: row.filename,
                          oldPath: row.previous_filename ?? row.filename,
                          patch: (row.patch ?? "").slice(0, PATCH_MOST)
                      })
                  );
        files.push(...rows);
        if (rows.length < 100) return { files, more: false };
    }
    return { files, more: true };
}

export async function pullPatches(
    userId: string,
    source: string,
    number: number
): Promise<{ files: ChangedFile[]; more: boolean } | null> {
    const repo = await repoFor(userId, source);
    return repo ? filesOf(repo, number) : null;
}

export function checkState(word: string): CheckRow["state"] {
    if (["success", "neutral", "skipped", "warning", "manual"].includes(word)) return "passed";
    if (["failure", "failed", "error", "canceled", "cancelled", "timed_out", "action_required"].includes(word))
        return "failed";
    return "running";
}

const link = (url: string | null | undefined) => (url?.startsWith("https://") ? url : "");
const words = z.string().nullish();

const statusRow = z.object({
    context: words,
    name: words,
    state: words,
    status: words,
    target_url: words
});
const checkRuns = z.object({
    check_runs: z.array(
        z.object({ name: z.string(), status: z.string(), conclusion: words, html_url: words })
    )
});

export async function pullChecks(
    userId: string,
    source: string,
    number: number
): Promise<{ checks: CheckRow[] } | null> {
    const repo = await repoFor(userId, source);
    if (!repo) return null;
    const { host } = repo.source;
    const segment = host === "gitlab" ? "merge_requests" : "pulls";
    const pull = await repo.ask(
        `${repo.root}/${segment}/${number}`,
        z.object({ sha: words, head: z.object({ sha: words }).nullish() })
    );
    const sha = pull.head?.sha ?? pull.sha;
    if (!sha || !/^[0-9a-f]{7,64}$/i.test(sha)) return { checks: [] };
    const from = (rows: z.output<typeof statusRow>[]): CheckRow[] =>
        rows.map((row) => ({
            name: row.context ?? row.name ?? "",
            state: checkState(row.state ?? row.status ?? ""),
            url: link(row.target_url)
        }));
    if (host === "gitlab")
        return {
            checks: from(
                await repo.ask(
                    `${repo.root}/repository/commits/${sha}/statuses?per_page=100`,
                    z.array(statusRow)
                )
            )
        };
    const statuses = repo
        .ask(
            `${repo.root}/commits/${sha}/status`,
            z.object({ statuses: z.array(statusRow).nullish() })
        )
        .then((answer) => from(answer.statuses ?? []));
    if (host === "gitea") return { checks: await statuses };
    // GitHub keeps its own CI apart from the statuses others report, and a
    // sign-in may be allowed only one of the two.
    const runs = repo
        .ask(`${repo.root}/commits/${sha}/check-runs?per_page=100`, checkRuns)
        .then((answer) =>
            answer.check_runs.map((row) => ({
                name: row.name,
                state: row.status === "completed" ? checkState(row.conclusion ?? "") : ("running" as const),
                url: link(row.html_url)
            }))
        );
    const [one, other] = await Promise.allSettled([runs, statuses]);
    if (one.status === "rejected" && other.status === "rejected") throw one.reason;
    return {
        checks: [
            ...(one.status === "fulfilled" ? one.value : []),
            ...(other.status === "fulfilled" ? other.value : [])
        ]
    };
}

/** A comment on one line, on the commit the person was reading. */
export async function commentOnLine(
    userId: string,
    change: Extract<shapes.IssueChange, { op: "line" }>
): Promise<{ number: number } | null> {
    const repo = await repoFor(userId, change.source);
    if (!repo) return null;
    const { number, path, oldPath, sha, body, before, after } = change;
    const any = z.unknown();
    if (repo.source.host === "github")
        await repo.ask(
            `${repo.root}/pulls/${number}/comments`,
            any,
            {
                body,
                commit_id: sha,
                path,
                line: after ?? before,
                side: after === null ? "LEFT" : "RIGHT"
            },
            "POST"
        );
    else if (repo.source.host === "gitea")
        await repo.ask(
            `${repo.root}/pulls/${number}/reviews`,
            any,
            {
                event: "COMMENT",
                commit_id: sha,
                comments: [
                    {
                        path,
                        body,
                        ...(after === null ? { old_position: before } : { new_position: after })
                    }
                ]
            },
            "POST"
        );
    else {
        const at = `${repo.root}/merge_requests/${number}`;
        const { diff_refs: refs } = await repo.ask(
            at,
            z.object({
                diff_refs: z.object({
                    base_sha: z.string(),
                    start_sha: z.string(),
                    head_sha: z.string()
                })
            })
        );
        // The branch moved since the lines were read, so they may be others now.
        if (refs.head_sha !== sha) throw new IssueError(409);
        await repo.ask(
            `${at}/discussions`,
            any,
            {
                body,
                position: {
                    position_type: "text",
                    ...refs,
                    old_path: oldPath,
                    new_path: path,
                    ...(before === null ? {} : { old_line: before }),
                    ...(after === null ? {} : { new_line: after })
                }
            },
            "POST"
        );
    }
    return { number };
}
