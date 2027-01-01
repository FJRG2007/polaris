/**
 * What a person does to a pull request besides merging it: ready for review,
 * back to draft, closed, reopened, and its failed checks run again. The code
 * host enforces their own permission; its refusal is handed back as said.
 *
 * REST: docs.github.com/en/rest/pulls/pulls#update-a-pull-request and
 * docs.github.com/en/rest/actions/workflow-runs. The draft state is only in
 * GraphQL: markPullRequestReadyForReview and convertPullRequestToDraft.
 */

export const PULL_CHANGES = ["ready", "draft", "close", "reopen", "rerun"] as const;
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
        const mutation =
            change === "ready" ? "markPullRequestReadyForReview" : "convertPullRequestToDraft";
        const done = await call(token, `${API}/graphql`, "POST", {
            query: `mutation($id:ID!){ ${mutation}(input:{pullRequestId:$id}){ clientMutationId } }`,
            variables: { id }
        });
        // GraphQL answers 200 with its refusal in `errors`.
        return done.ok && !done.body["errors"] ? { ok: true } : refused(done);
    } catch {
        return { ok: false, reason: "failed", message: "" };
    }
}
