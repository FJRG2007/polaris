/**
 * What a failed run's error means, as a reader without a terminal would put it.
 *
 * The stored error stays exactly as the source or destination said it - that is
 * what somebody asked for help needs - and this only picks the plain sentence to
 * show above it. Said as `progress.failure.<kind>` in the catalogs.
 */

export const FAILURE_KINDS = ["stopped", "disk", "memory", "network", "denied", "other"] as const;

export type FailureKind = (typeof FAILURE_KINDS)[number];

/** The kind of trouble a raw error message describes. */
export function failureKind(raw: string | null | undefined): FailureKind {
    const text = (raw ?? "").toLowerCase();
    if (text.includes("stopped before it finished")) return "stopped";
    if (/enospc|no space left|disk full|quota/.test(text)) return "disk";
    if (/invalid string length|out of memory|heap|enomem|allocation failed/.test(text)) return "memory";
    if (/econnrefused|econnreset|etimedout|enotfound|ehostunreach|socket hang up|timed out|network|unreachable|stopped answering/.test(text)) {
        return "network";
    }
    if (/eacces|eperm|\b40[13]\b|forbidden|unauthori[sz]ed|access denied|permission|invalid credentials|authentication/.test(text)) {
        return "denied";
    }
    return "other";
}
