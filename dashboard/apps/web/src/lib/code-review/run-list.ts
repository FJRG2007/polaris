/**
 * How a list of runs reads: why each failure happened, what fixes it, and which
 * failures are one problem said many times. Pure and client-safe, so the choices
 * can be asserted without a screen.
 */

import type { GateStepReport } from "@/lib/agents/agent-gate";
import type { AgentExecution, AgentRunState, AgentTrigger } from "@polaris/core";

/** One run, as the list shows it. */
export interface ReviewRun {
    readonly id: string;
    readonly repoId: string;
    readonly repoFullName: string;
    readonly trigger: AgentTrigger;
    readonly execution: AgentExecution;
    /** The runner pool it ran on, when it ran on one. */
    readonly poolName: string | null;
    readonly state: AgentRunState;
    /** Set while it waits for a plan limit to reset. */
    readonly heldUntil?: string | null;
    /** The model's name as the catalog has it. */
    readonly model: string;
    readonly accountName: string | null;
    /** Whose model it was, for the sentence and the page that adds credit. */
    readonly provider: { readonly name: string; readonly topUpUrl: string | null } | null;
    readonly number: number | null;
    readonly isPull: boolean;
    readonly title: string | null;
    readonly githubRunId: string | null;
    readonly createdAt: string;
    readonly startedAt: string | null;
    readonly finishedAt: string | null;
    readonly failureKind: string | null;
    /** What was stored when it failed: Markdown, or a sentence of Polaris's own. */
    readonly error: string | null;
    readonly gateSteps: readonly GateStepReport[];
}

/** What the list can be narrowed to. `active` is queued or running. */
export const RUN_STATE_FILTERS = ["all", "active", "succeeded", "failed", "cancelled"] as const;
export type RunStateFilter = (typeof RUN_STATE_FILTERS)[number];

export type RunCause =
    "credit" | "key" | "model" | "busy" | "context" | "credentials" | "stuck" | "other";

const CAUSES: Readonly<Record<string, RunCause>> = {
    "provider-billing": "credit",
    "router-billing": "credit",
    "api-key": "key",
    "model-not-found": "model",
    "model-access": "model",
    "no-provider": "model",
    "rate-ceiling": "busy",
    context: "context",
    "secrets-unavailable": "credentials",
    hang: "stuck"
};

/** Why a run failed, or null when it did not. A run stored before failures were
 *  classified is read by the one phrase every out-of-credit message carries. */
export function runCause(run: Pick<ReviewRun, "state" | "failureKind" | "error">): RunCause | null {
    if (run.state !== "failed") return null;
    const known = run.failureKind ? CAUSES[run.failureKind] : undefined;
    if (known) return known;
    return /\bout of credit\b/i.test(run.error ?? "") ? "credit" : "other";
}

/** The one thing worth pressing about a failure. */
export type RunFix = "credit" | "key" | "model" | "retry";

export function runFix(cause: RunCause): RunFix {
    if (cause === "credit" || cause === "key") return cause;
    return cause === "model" || cause === "context" ? "model" : "retry";
}

/** Two failures with the same key are the same problem. */
function problemOf(run: ReviewRun): string | null {
    const cause = runCause(run);
    if (cause === null) return null;
    if (cause === "credit" || cause === "key") return `${cause}:${run.provider?.name ?? ""}`;
    if (cause === "model" || cause === "context") return `${cause}:${run.model}`;
    // Nothing classified it, so only the very same message is the same problem.
    return cause === "other" ? `${cause}:${run.error ?? ""}` : cause;
}

/** A line of the list: a run, or the heading of several failures in a row. */
export type RunEntry =
    | { readonly kind: "run"; readonly run: ReviewRun; readonly nested: boolean }
    | {
          readonly kind: "group";
          readonly id: string;
          /** The newest of them, whose cause and fix the heading shows. */
          readonly run: ReviewRun;
          readonly count: number;
          readonly open: boolean;
          /** The list ends inside this group with more to read, so it may be longer. */
          readonly more: boolean;
      };

/**
 * Failures in a row with the same cause, folded into one line.
 *
 * A group is known by its oldest run read so far: new failures arrive at the
 * top, so an open group stays open as they do.
 */
export function groupRuns(
    runs: readonly ReviewRun[],
    open: ReadonlySet<string>,
    hasMore = false
): RunEntry[] {
    const out: RunEntry[] = [];
    for (let at = 0; at < runs.length;) {
        const problem = problemOf(runs[at]!);
        let end = at + 1;
        while (problem !== null && end < runs.length && problemOf(runs[end]!) === problem) end += 1;
        const block = runs.slice(at, end);
        if (block.length > 1) {
            const isOpen = block.some((run) => open.has(run.id));
            out.push({
                kind: "group",
                id: block.at(-1)!.id,
                run: block[0]!,
                count: block.length,
                open: isOpen,
                more: hasMore && end === runs.length
            });
            if (isOpen) for (const run of block) out.push({ kind: "run", run, nested: true });
        } else out.push({ kind: "run", run: block[0]!, nested: false });
        at = end;
    }
    return out;
}

/** Where the run's work is: its pull request, its issue, or the repository. */
export function runTarget(run: ReviewRun): string {
    const base = `https://github.com/${run.repoFullName}`;
    if (run.number === null) return base;
    return `${base}/${run.isPull ? "pull" : "issues"}/${run.number}`;
}

/** The GitHub job that ran it. Null until the job reports in, and for a run on
 *  the Polaris server, which has none. */
export function runJobUrl(run: ReviewRun): string | null {
    return run.githubRunId
        ? `https://github.com/${run.repoFullName}/actions/runs/${run.githubRunId}`
        : null;
}

/** How long it took, or has taken so far, in milliseconds. Null before it starts. */
export function runDuration(
    run: Pick<ReviewRun, "startedAt" | "finishedAt">,
    now: number
): number | null {
    if (!run.startedAt) return null;
    const end = run.finishedAt ? Date.parse(run.finishedAt) : now;
    return Math.max(0, end - Date.parse(run.startedAt));
}
