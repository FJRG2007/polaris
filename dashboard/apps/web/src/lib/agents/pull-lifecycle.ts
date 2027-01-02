/**
 * What a person does to a pull request besides merging it: ready for review,
 * back to draft, closed, reopened, its failed checks run again, its title and
 * base changed, and merged by the host once it can be. The code
 * host enforces their own permission; its refusal is handed back as said.
 *
 * REST: docs.github.com/en/rest/pulls/pulls#update-a-pull-request and
 * docs.github.com/en/rest/actions/workflow-runs. The draft state is only in
 * GraphQL: markPullRequestReadyForReview and convertPullRequestToDraft, and so
 * is auto-merge: enablePullRequestAutoMerge and disablePullRequestAutoMerge.
 * What was said on it is changed by its GraphQL id, as its timeline names it.
 */

import { stripAnsi } from "@/lib/log-lines";
import type { Reaction } from "@/lib/agents/pull-reactions";
import type { SaidKind } from "@/lib/agents/session-pr-timeline";

export const PULL_CHANGES = ["ready", "draft", "close", "reopen", "rerun", "noAutoMerge"] as const;
export type PullChange = (typeof PULL_CHANGES)[number];

export type PullChangeResult =
    | { ok: true }
    | { ok: false; reason: "notAllowed" | "nothing" | "failed"; message: string };

const API = "https://api.github.com";
const TIMEOUT_MS = 10_000;
/** The most failed runs one press starts again. */
const RERUN_MAX = 10;

interface Answer {
    readonly ok: boolean;
    readonly status: number;
    readonly body: Record<string, unknown>;
}

async function call(token: string, url: string, method: string, body?: unknown): Promise<Answer> {
    const res = await fetch(url, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(body === undefined ? {} : { "Content-Type": "application/json" })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const read: unknown = await res.json().catch(() => null);
    return {
        ok: res.ok,
        status: res.status,
        body: typeof read === "object" && read !== null ? (read as Record<string, unknown>) : {}
    };
}

function refused(answer: Answer): PullChangeResult {
    const errors = answer.body["errors"];
    const first = Array.isArray(errors) ? (errors[0] as { message?: unknown } | undefined) : null;
    const said = first?.message ?? answer.body["message"];
    return {
        ok: false,
        reason: answer.status === 403 || answer.status === 404 ? "notAllowed" : "failed",
        message: typeof said === "string" ? said.slice(0, 500) : ""
    };
}

export async function changePull(
    owner: string,
    repo: string,
    number: number,
    change: PullChange,
    token: string
): Promise<PullChangeResult> {
    const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const pull = `${base}/pulls/${number}`;
    try {
        if (change === "close" || change === "reopen") {
            const state = change === "close" ? "closed" : "open";
            const done = await call(token, pull, "PATCH", { state });
            return done.ok ? { ok: true } : refused(done);
        }
        const read = await call(token, pull, "GET");
        if (!read.ok) return refused(read);
        if (change === "rerun") {
            const sha = (read.body["head"] as { sha?: unknown } | undefined)?.sha;
            if (typeof sha !== "string") return refused(read);
            const runs = await call(
                token,
                `${base}/actions/runs?head_sha=${encodeURIComponent(sha)}&status=failure&per_page=${RERUN_MAX}`,
                "GET"
            );
            if (!runs.ok) return refused(runs);
            const ids = (
                (runs.body["workflow_runs"] as { id?: unknown }[] | undefined) ?? []
            ).flatMap((run) => (Number.isInteger(run.id) ? [run.id as number] : []));
            if (ids.length === 0) return { ok: false, reason: "nothing", message: "" };
            for (const id of ids) {
                const again = await call(
                    token,
                    `${base}/actions/runs/${id}/rerun-failed-jobs`,
                    "POST"
                );
                if (!again.ok) return refused(again);
            }
            return { ok: true };
        }
        const id = read.body["node_id"];
        if (typeof id !== "string") return refused(read);
        return await mutate(token, MUTATIONS[change], { pullRequestId: id });
    } catch {
        return { ok: false, reason: "failed", message: "" };
    }
}

const MUTATIONS = {
    ready: "markPullRequestReadyForReview",
    draft: "convertPullRequestToDraft",
    noAutoMerge: "disablePullRequestAutoMerge"
} as const;

async function mutate(
    token: string,
    name: string,
    input: Record<string, unknown>
): Promise<PullChangeResult> {
    const type = `${name.charAt(0).toUpperCase()}${name.slice(1)}Input`;
    const done = await call(token, `${API}/graphql`, "POST", {
        query: `mutation($input:${type}!){ ${name}(input:$input){ clientMutationId } }`,
        variables: { input }
    });
    // GraphQL answers 200 with its refusal in `errors`.
    return done.ok && !done.body["errors"] ? { ok: true } : refused(done);
}

export type CommentChange =
    | { action: "react" | "unreact"; content: Reaction }
    | { action: "edit"; body: string }
    | { action: "delete" };

/** A reaction put on or taken off something said on a pull request, its words
 *  changed, or it taken away. */
export async function changeComment(
    kind: SaidKind,
    id: string,
    change: CommentChange,
    token: string
): Promise<PullChangeResult> {
    try {
        switch (change.action) {
            case "react":
            case "unreact":
                return await mutate(
                    token,
                    change.action === "react" ? "addReaction" : "removeReaction",
                    { subjectId: id, content: change.content }
                );
            case "edit": {
                const { body } = change;
                if (kind === "comment") return await mutate(token, "updateIssueComment", { id, body });
                return kind === "review"
                    ? await mutate(token, "updatePullRequestReview", { pullRequestReviewId: id, body })
                    : await mutate(token, "updatePullRequestReviewComment", {
                          pullRequestReviewCommentId: id,
                          body
                      });
            }
            case "delete":
                // A review that was sent cannot be deleted, only dismissed.
                if (kind === "review") return { ok: false, reason: "notAllowed", message: "" };
                return await mutate(
                    token,
                    kind === "comment" ? "deleteIssueComment" : "deletePullRequestReviewComment",
                    { id }
                );
        }
    } catch {
        return { ok: false, reason: "failed", message: "" };
    }
}

const pullUrl = (owner: string, repo: string, number: number) =>
    `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`;

/** Leaves the merge to the host: it happens once the required reviews and
 *  checks are in, and only on the commit the person was looking at. */
export async function mergeWhenReady(
    owner: string,
    repo: string,
    number: number,
    input: { method: "merge" | "squash" | "rebase"; sha?: string },
    token: string
): Promise<PullChangeResult> {
    try {
        const read = await call(token, pullUrl(owner, repo, number), "GET");
        const id = read.body["node_id"];
        if (!read.ok || typeof id !== "string") return refused(read);
        return await mutate(token, "enablePullRequestAutoMerge", {
            pullRequestId: id,
            mergeMethod: input.method.toUpperCase(),
            ...(input.sha ? { expectedHeadOid: input.sha } : {})
        });
    } catch {
        return { ok: false, reason: "failed", message: "" };
    }
}

/** A new title, a new base branch, or both. */
export async function editPull(
    owner: string,
    repo: string,
    number: number,
    input: { title?: string; base?: string },
    token: string
): Promise<PullChangeResult> {
    try {
        const done = await call(token, pullUrl(owner, repo, number), "PATCH", input);
        return done.ok ? { ok: true } : refused(done);
    } catch {
        return { ok: false, reason: "failed", message: "" };
    }
}

/** How much of the end of a log is kept while it is read. */
const LOG_KEPT = 512 * 1024;
/** The most lines of it a reader is shown. */
const LOG_LINES = 300;

/** The job a check's link leads to, when it is one of the host's own. */
export function jobOf(url: string | null): number | null {
    const id = /\/actions\/runs\/\d+\/job\/(\d{1,15})(?:[/?#]|$)/.exec(url ?? "")?.[1];
    return id ? Number(id) : null;
}

/** What one finished job printed, down to what made it fail. */
export async function jobLog(
    owner: string,
    repo: string,
    job: number,
    token: string
): Promise<{ ok: true; log: string } | { ok: false; reason: "notAllowed" | "nothing" | "failed" }> {
    try {
        // Answers with a redirect to where the log is stored; the token is not
        // sent on to another host.
        const res = await fetch(
            `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/jobs/${job}/logs`,
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28"
                },
                cache: "no-store",
                signal: AbortSignal.timeout(TIMEOUT_MS * 2)
            }
        );
        if (!res.ok || !res.body) {
            void res.body?.cancel().catch(() => undefined);
            // Not there yet, or no longer kept.
            if (res.status === 404 || res.status === 410) return { ok: false, reason: "nothing" };
            return { ok: false, reason: res.status === 403 ? "notAllowed" : "failed" };
        }
        const decoder = new TextDecoder();
        let text = "";
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            text += decoder.decode(chunk, { stream: true });
            if (text.length > LOG_KEPT * 2) text = text.slice(-LOG_KEPT);
        }
        const log = readableLog(text);
        return log ? { ok: true, log } : { ok: false, reason: "nothing" };
    } catch {
        return { ok: false, reason: "failed" };
    }
}

/** A raw log without its time stamps, colors and marks, ending at the last
 *  error it reports: what follows is the machine being put away. Pure. */
export function readableLog(raw: string): string {
    const lines = raw
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map((line) => stripAnsi(line).replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
    const last = lines.map((line) => line.startsWith("##[error]")).lastIndexOf(true);
    return lines
        .slice(0, last >= 0 ? last + 1 : undefined)
        .filter((line) => !/^##\[(?:end)?group\]\s*$|^##\[endgroup\]/.test(line))
        .slice(-LOG_LINES)
        .map((line) => line.replace(/^##\[(?:group|command|debug|section)\]/, "").replace(/^##\[(error|warning|notice)\]/, "$1: "))
        .join("\n")
        .trim();
}
