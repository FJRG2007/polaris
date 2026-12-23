/**
 * What a repository's row says went wrong: the latest run's outcome, in the
 * reader's words. Pure.
 */

import { knownAgentText } from "@/lib/agents/words";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { CREDIT_FAILURE_KINDS } from "@/lib/agents/agent-pause";
import { PLAN_LIMIT_MESSAGE } from "@/lib/polar/provider-failure";

export interface LatestRun {
    readonly state: string;
    readonly error: string | null;
    readonly failureKind: string | null;
}

export interface RepoFailure {
    /** A run's outcome, or the repository's own setup. */
    readonly from: "run" | "setup";
    readonly error: string | null;
    readonly failureKind: string | null;
}

/**
 * The failure that still stands. A failed latest run says why itself. The
 * repository's stored error carries no date, so on the server - which needs no
 * setup of its own - any run since makes it old news.
 */
export function repoFailure(
    repo: { readonly execution: string; readonly error: string | null },
    latest: LatestRun | null | undefined
): RepoFailure | null {
    if (latest?.state === "failed")
        return { from: "run", error: latest.error, failureKind: latest.failureKind };
    if (latest && repo.execution === "server") return null;
    return repo.error ? { from: "setup", error: repo.error, failureKind: null } : null;
}

const LIMIT_TEXT = /usage.?limit|rate.?limit|\b429\b|hit your (?:[\w-]+ )?limit|limit reached/i;

/** The sentence shown for a failure. Text nobody wrote for a reader is never shown. */
export function failureSentence(t: NamespaceTranslator<"agents">, failure: RepoFailure): string {
    const { error } = failure;
    const known = error ? knownAgentText(t, error) : null;
    if (known) return known;
    if (CREDIT_FAILURE_KINDS.includes(failure.failureKind ?? "")) return t("text.runNoCredit");
    if (error && (error.startsWith(PLAN_LIMIT_MESSAGE) || LIMIT_TEXT.test(error)))
        return t("text.runUsageLimit");
    return t(failure.from === "run" ? "text.runFailed" : "text.setupFailed");
}
