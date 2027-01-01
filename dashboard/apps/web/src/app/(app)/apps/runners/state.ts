/** What a run, job or step is doing, from GitHub's status and conclusion. */

export type State = "queued" | "running" | "success" | "failure" | "canceled" | "skipped" | "neutral";

export function stateOf(status: string, conclusion: string | null): State {
    if (status === "in_progress") return "running";
    if (status !== "completed") return "queued";
    if (conclusion === "success") return "success";
    if (conclusion === "failure" || conclusion === "timed_out" || conclusion === "startup_failure") return "failure";
    if (conclusion === "cancelled") return "canceled";
    return conclusion === "skipped" ? "skipped" : "neutral";
}
