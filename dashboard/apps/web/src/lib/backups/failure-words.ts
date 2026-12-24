/**
 * What a failed run's error means, as a reader without a terminal would put it.
 *
 * The stored error stays exactly as the source or destination said it - that is
 * what somebody asked for help needs - and this only picks the plain sentence to
 * show above it. Said as `progress.failure.<kind>` in the catalogs.
 */

import type { ProgressStep, StepCode } from "./progress";

export const FAILURE_KINDS = [
    "stopped",
    "disk",
    "memory",
    "network",
    "networkSource",
    "denied",
    "deniedSource",
    "other"
] as const;

export type FailureKind = (typeof FAILURE_KINDS)[number];

/** Steps that mean the run had moved on to its destinations. */
const AT_DESTINATION: ReadonlySet<StepCode> = new Set([
    "copying",
    "copied",
    "copyFailed",
    "pruning"
]);

/** Steps that close a run and say nothing about where it was. */
const CLOSING: ReadonlySet<StepCode> = new Set(["failed", "finished"]);

/**
 * Whether the run broke at a destination, from the last step it reported. A
 * run with no steps (one from before they were kept) is read as a destination,
 * since that is where most of them fail.
 */
export function failedAtDestination(steps: readonly Pick<ProgressStep, "code">[]): boolean {
    const last = [...steps].reverse().find((step) => !CLOSING.has(step.code));
    return last ? AT_DESTINATION.has(last.code) : steps.length === 0;
}

/** The kind of trouble a raw error message describes, at the step the run reached. */
export function failureKind(
    raw: string | null | undefined,
    steps: readonly Pick<ProgressStep, "code">[] = []
): FailureKind {
    const atDestination = failedAtDestination(steps);
    const text = (raw ?? "").toLowerCase();
    if (text.includes("stopped before it finished")) return "stopped";
    if (/enospc|no space left|disk full|quota/.test(text)) return "disk";
    if (/invalid string length|out of memory|heap|enomem|allocation failed/.test(text))
        return "memory";
    if (
        /econnrefused|econnreset|etimedout|enotfound|ehostunreach|socket hang up|timed out|network|unreachable|stopped answering/.test(
            text
        )
    ) {
        return atDestination ? "network" : "networkSource";
    }
    if (
        /eacces|eperm|\b40[13]\b|forbidden|unauthori[sz]ed|access denied|permission|invalid credentials|authentication/.test(
            text
        )
    ) {
        return atDestination ? "denied" : "deniedSource";
    }
    return "other";
}
