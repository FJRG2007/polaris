/**
 * The one comment on a pull request that says where Polaris's review of it
 * stands: queued, running, posted, or failed and why.
 *
 * Written by the dashboard and not by the run, so a container that dies before
 * it posts anything still leaves its author an answer. What it says is read
 * from the newest server run of the pull request at the moment of writing, so
 * calls that arrive out of order, or about an older run, cannot put it back.
 *
 * The reason of a failure is chosen from sentences written here or already
 * worded for readers. A run's own error can carry a log line, a path or a
 * daemon's message, and none of that is published.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as github from "@/lib/github-service";
import { knownAgentText } from "@/lib/agents/words";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { upsertMarkedComment } from "@/lib/github-marked-comment";

export const RUN_STATUS_COMMENT_MARK = "<!-- polaris-run-status -->";

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;

const RATE_LIMITED = "The model provider refused the request because of a rate limit.";
const KEY_REFUSED = "The model provider refused the key or sign-in the review uses.";
const OUT_OF_CREDIT = "The model account has no credit or budget left.";
const MODEL_UNAVAILABLE = "The configured model is not available to this account.";

/** By the classification the run reported (`RunErrorKind` in the runtime). */
const BY_KIND: Readonly<Record<string, string>> = {
    "router-billing": OUT_OF_CREDIT,
    "provider-billing": OUT_OF_CREDIT,
    "api-key": KEY_REFUSED,
    "secrets-unavailable": "The keys the review needs were not available to it.",
    "model-not-found": MODEL_UNAVAILABLE,
    "model-access": MODEL_UNAVAILABLE,
    "no-provider": MODEL_UNAVAILABLE,
    "rate-ceiling": RATE_LIMITED,
    context: "The change is too large for the model to read.",
    hang: "The agent stopped responding."
};

/** By what the error says, for a run that died before it could classify it. */
const BY_TEXT: readonly (readonly [RegExp, string])[] = [
    [/\b429\b|rate.?limit|too many requests|usage limit/i, RATE_LIMITED],
    [/insufficient.{0,10}(balance|credit|quota)|credit balance|\b402\b/i, OUT_OF_CREDIT],
    [/\b401\b|\b403\b|unauthorized|invalid.{0,10}api.?key|authentication/i, KEY_REFUSED],
    [/overloaded|\b(500|502|503|529)\b/i, "The model provider was unavailable."]
];

/** Why a run ended, in words that may be read by anybody who sees the pull
 *  request, or null when there is nothing safe to add. */
export function publicRunReason(error: string | null, failureKind: string | null): string | null {
    if (failureKind && Object.hasOwn(BY_KIND, failureKind)) return BY_KIND[failureKind] ?? null;
    if (!error) return null;
    // Carries the last line of a log after the colon, which only BY_TEXT reads.
    const fromLog = error.startsWith("The run stopped before it reported:");
    // Only whether the sentence is one of the known ones matters, not its wording.
    const asIs = ((key: string) => key) as unknown as NamespaceTranslator<"agents">;
    if (!fromLog && knownAgentText(asIs, error) !== null) return error;
    return BY_TEXT.find(([pattern]) => pattern.test(error))?.[1] ?? null;
}

interface StatusRun {
    state: string;
    startedAt: Date | null;
    heldUntil?: Date | null;
    error: string | null;
    failureKind: string | null;
}

function statusText(run: StatusRun): string {
    if (run.state === "succeeded") return "Review posted.";
    if (run.state === "failed" || run.state === "cancelled") {
        const what = run.state === "failed" ? "The review failed." : "The review was cancelled.";
        const why =
            publicRunReason(run.error, run.failureKind) ??
            (run.state === "failed" ? "The details are on the run in Polaris." : null);
        return why ? `${what} ${why}` : what;
    }
    if (run.state === "queued" && run.heldUntil) {
        const at = run.heldUntil.toISOString().slice(0, 16).replace("T", " ");
        return `Waiting for the model plan limit. The review starts at ${at} UTC.`;
    }
    // Claimed for a slot counts as started: the container can take minutes.
    return run.state === "running" || run.startedAt
        ? "Review in progress."
        : "Review queued. It starts when there is room for it.";
}

/** Writes to one pull request go one after another, or two could both find no
 *  comment and post one each. */
const writing = new Map<string, Promise<void>>();

async function write(fullName: string, number: number): Promise<void> {
    const run = await prisma.agentRun.findFirst({
        where: { execution: "server", prNumber: number, repo: { repoFullName: fullName } },
        orderBy: { createdAt: "desc" },
        select: { state: true, startedAt: true, heldUntil: true, error: true, failureKind: true }
    });
    const [owner, name] = fullName.split("/");
    if (!run || !owner || !name) return;
    const token = await github.githubAppInstallationToken(owner, {
        repositories: [name],
        permissions: { pull_requests: "write" }
    });
    if (!token) return;
    const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    await upsertMarkedComment({
        request: (path, init) =>
            fetch(`${base}${path}`, {
                ...init,
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: "application/vnd.github+json",
                    "Content-Type": "application/json",
                    "User-Agent": "polaris",
                    "X-GitHub-Api-Version": "2022-11-28"
                },
                cache: "no-store",
                signal: AbortSignal.timeout(TIMEOUT_MS)
            }),
        number,
        mark: RUN_STATUS_COMMENT_MARK,
        text: `**Polaris review**\n\n${statusText(run)}`,
        // A review that was posted speaks for itself where nothing was said yet.
        create: run.state !== "succeeded"
    });
}

/** Bring the pull request's status comment up to date after a change to a run.
 *  Never throws: a comment that cannot be written must not fail the run. */
export async function reportRunStatus(runId: string): Promise<void> {
    try {
        const run = await prisma.agentRun.findUnique({
            where: { id: runId },
            select: { execution: true, prNumber: true, repo: { select: { repoFullName: true } } }
        });
        if (run?.execution !== "server" || !run.prNumber) return;
        const { prNumber, repo } = run;
        const key = `${repo.repoFullName}#${prNumber}`;
        const next = (writing.get(key) ?? Promise.resolve())
            .catch(() => undefined)
            .then(() => write(repo.repoFullName, prNumber));
        writing.set(key, next);
        try {
            await next;
        } finally {
            if (writing.get(key) === next) writing.delete(key);
        }
    } catch (error) {
        console.error(`[agent-runs] run ${runId}: could not write its status comment:`, error);
    }
}
