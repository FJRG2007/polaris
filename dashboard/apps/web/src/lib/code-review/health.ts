/**
 * What is wrong, in order, when code review is on and nothing seems to happen.
 * Pure: the page gathers the facts and this decides which sentences they earn,
 * so the choices can be asserted without GitHub or a database.
 */

import { CREDIT_FAILURE_KINDS } from "@/lib/agents/agent-pause";

/** How long without a single event from GitHub counts as silence. */
export const SILENT_AFTER_MS = 3 * 24 * 3_600_000;
/** How many of the latest runs have to fail the same way to blame the provider. */
export const FAILED_RUNS_BLAMED = 2;

export interface HealthRun {
    readonly state: string;
    readonly failureKind: string | null;
    readonly createdAt: Date;
    readonly model: string;
    /** Why it failed, already in the reader's words. */
    readonly reason?: string;
}

export interface HealthFacts {
    readonly now: Date;
    /** Repositories with code review on. Nothing to say when there are none. */
    readonly enabledRepos: number;
    /** When the oldest of them was turned on, or when this instance began noting events if later. */
    readonly enabledSince: Date | null;
    /** Last event of any kind GitHub delivered; null when none was ever seen. */
    readonly lastEventAt: Date | null;
    /** GitHub's own record, null when it could not be asked. */
    readonly webhook: {
        readonly url: string | null;
        readonly expectedUrl: string | null;
        readonly recent: readonly {
            readonly at: string;
            readonly statusCode: number;
            readonly ok: boolean;
        }[];
    } | null;
    readonly pause: { readonly reason: "manual" | "credits"; readonly since: string } | null;
    /** Newest first. */
    readonly runs: readonly HealthRun[];
    readonly hasModel: boolean;
}

export type HealthIssue =
    | { kind: "no-model" }
    | { kind: "paused"; reason: "manual" | "credits"; since: string }
    | { kind: "webhook-url"; current: string | null; expected: string }
    | { kind: "webhook-failing"; statusCode: number; at: string }
    | { kind: "silent"; since: Date | null }
    | { kind: "provider-credit"; model: string }
    | { kind: "runs-failing"; count: number; reason?: string };

export function codeReviewIssues(facts: HealthFacts): HealthIssue[] {
    if (facts.enabledRepos === 0) return [];
    const out: HealthIssue[] = [];
    if (!facts.hasModel) out.push({ kind: "no-model" });
    if (facts.pause) out.push({ kind: "paused", ...facts.pause });

    const hook = facts.webhook;
    const urlWrong = !!hook && !!hook.expectedUrl && hook.url !== hook.expectedUrl;
    if (hook && hook.expectedUrl && urlWrong) {
        out.push({ kind: "webhook-url", current: hook.url, expected: hook.expectedUrl });
    } else if (hook?.recent[0] && !hook.recent[0].ok) {
        out.push({
            kind: "webhook-failing",
            statusCode: hook.recent[0].statusCode,
            at: hook.recent[0].at
        });
    }

    // Silence only counts once the repository has had time to hear something, and
    // is not repeated when GitHub's own record already explains it.
    const waited =
        facts.enabledSince && facts.now.getTime() - facts.enabledSince.getTime() > SILENT_AFTER_MS;
    const quiet = facts.lastEventAt
        ? facts.now.getTime() - facts.lastEventAt.getTime() > SILENT_AFTER_MS
        : true;
    if (
        waited &&
        quiet &&
        !out.some((i) => i.kind === "webhook-url" || i.kind === "webhook-failing")
    )
        out.push({ kind: "silent", since: facts.lastEventAt });

    const latest = facts.runs.slice(0, FAILED_RUNS_BLAMED);
    const newest = latest[0];
    if (
        newest &&
        latest.length === FAILED_RUNS_BLAMED &&
        latest.every((run) => run.state === "failed")
    ) {
        if (latest.every((run) => CREDIT_FAILURE_KINDS.includes(run.failureKind ?? ""))) {
            // The pause above already says it; naming the model is what is new.
            out.push({ kind: "provider-credit", model: newest.model });
        } else
            out.push({
                kind: "runs-failing",
                count: latest.length,
                ...(newest.reason ? { reason: newest.reason } : {})
            });
    }
    return out;
}
