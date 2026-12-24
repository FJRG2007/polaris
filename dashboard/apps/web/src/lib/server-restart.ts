/**
 * A failure that is Polaris restarting under the page, not a fault in it.
 *
 * While an update rolls the dashboard over, a request in flight can land on the
 * container on its way out or reach nothing at all: the page's Server
 * Components render fails with only a digest ("An error occurred in the Server
 * Components render ... Reference: <digest>"), or the edge answers 502/503.
 * Reloading fixes it once the new container answers, so an error boundary that
 * sees one asks the server (`/api/version`) until it answers and reloads by
 * itself, with a calm "updating" card meanwhile instead of the failure screen.
 *
 * It never hides a real error: a server that answers at once, on the same build
 * and with no update under way, gets the ordinary card; so does one that has
 * not answered after `RESTART_WAIT_MS`. Pure, for the tests; the boundary half
 * is `use-restart-recovery.ts`.
 */

import { isNetworkError } from "@/lib/network-retry";

/** How long the page waits for Polaris to come back before showing the failure. */
export const RESTART_WAIT_MS = 5 * 60 * 1000;

/** The pause before each look at the server; the last one repeats. */
export const RESTART_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

/** Reloads one tab may spend coming back from the same restart. */
export const RESTART_RELOAD_LIMIT = 3;

/** What the server says when a render failed on its side, or the edge in front of it did. */
const SERVER_SIDE = [
    /server components render/i,
    /\bdigest\b/i,
    /connection closed/i,
    /\bECONN(?:REFUSED|RESET)\b/,
    /socket hang up/i,
    /\b50[234]\b/,
    /bad gateway|service unavailable|gateway time-?out/i
];

/** Whether the failure came back from the server's side of a render or a request. */
export function isServerSideFailure(
    error: { message?: string; digest?: unknown } | null | undefined
): boolean {
    if (!error) return false;
    if (typeof error.digest === "string" && error.digest.length > 0) return true;
    const message = error.message ?? "";
    return SERVER_SIDE.some((pattern) => pattern.test(message));
}

/**
 * Whether a boundary should watch for a restart: a server-side failure always,
 * and a request that never reached the server only while an update is known to
 * be under way - otherwise it is the reader's own connection, which the
 * network retry and its card already answer.
 */
export function shouldWatchRestart(
    error: { name?: string; message?: string; digest?: unknown } | null | undefined,
    updating: boolean
): boolean {
    return isServerSideFailure(error) || (updating && isNetworkError(error));
}

export interface RestartLook {
    /** `fetchCurrentBuild()`: the build served, null when it does not say, undefined when the server did not answer. */
    readonly probe: string | null | undefined;
    /** The build this page was served with. */
    readonly served: string | null;
    /** Whether an earlier look found the server not answering. */
    readonly sawDown: boolean;
    /** Whether an update is known to be under way (`updateInProgress`). */
    readonly updating: boolean;
    /** How long the page has been waiting. */
    readonly elapsedMs: number;
}

export type RestartVerdict = "wait" | "reload" | "ordinary";

/** What one look at the server means for the page. */
export function decideRestart(look: RestartLook): RestartVerdict {
    if (look.elapsedMs >= RESTART_WAIT_MS) return "ordinary";
    if (look.probe === undefined) return "wait";
    if (look.probe !== null && look.served !== null && look.probe !== look.served) return "reload";
    if (look.sawDown || look.updating) return "reload";
    return "ordinary";
}

/** The pause before look number `attempt` (0-based). */
export function restartDelay(attempt: number): number {
    return RESTART_DELAYS_MS[Math.min(Math.max(0, attempt), RESTART_DELAYS_MS.length - 1)]!;
}
