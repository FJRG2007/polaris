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
 * It is the one comment of a server review: what the run is doing, what its
 * review found, the boxes that start more work, and a warning with when the next
 * review is possible where a usage limit stopped it.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as github from "@/lib/github-service";
import { publicAppUrl } from "@/lib/domain-service";
import { knownAgentText } from "@/lib/agents/words";
import { getCatalogModel } from "@/lib/agents/model-catalog";
import { PLAN_LIMIT_MESSAGE } from "@/lib/polar/provider-failure";
import { code, detailsBlock, pullFacts } from "@/lib/agents/run-status-details";
import { parseReport, progressBlock, reviewSections } from "@/lib/agents/run-report";
import { actionBoxes, actionOfPrompt, ACTION_NAMES } from "@/lib/agents/review-actions";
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
    id: string;
    state: string;
    trigger: string;
    prompt: string | null;
    startedAt: Date | null;
    createdAt: Date;
    model: string;
    heldUntil?: Date | null;
    error: string | null;
    failureKind: string | null;
    report: string | null;
}

/** Why Polaris started no run at all, so there is no row to read. */
export type RunRefusal = { kind: "paused" } | { kind: "usage-limit"; resetsAt?: number };

/** A GitHub warning block. */
function warning(title: string, lines: readonly string[]): string {
    return ["[!WARNING]", `**${title}**`, ...lines].map((line) => `> ${line}`).join("\n>\n");
}

function nextReview(resetsAt: number | undefined, now = Date.now()): string[] {
    if (!resetsAt || !Number.isFinite(resetsAt)) return [];
    const minutes = Math.ceil((resetsAt - now) / 60_000);
    if (minutes <= 0) return ["**The limit has reset.**"];
    const at = new Date(resetsAt).toISOString().slice(0, 16).replace("T", " ");
    const wait = minutes === 1 ? "1 minute" : `${minutes} minutes`;
    // The time too: the comment is not rewritten as the minutes pass.
    return [`**Next review available in ${wait}** (at ${at} UTC).`];
}

/** The usage page is linked only where the reader could open it. */
async function limitWarning(sentence: string, resetsAt?: number): Promise<string> {
    const base = await publicAppUrl().catch(() => null);
    const lines = [sentence, ...nextReview(resetsAt)];
    if (base) lines.push(`[Review usage](${base}/polar/settings/usage)`);
    return warning("Review limit reached", lines);
}

async function refusalText(refusal: RunRefusal): Promise<string> {
    if (refusal.kind === "usage-limit")
        return limitWarning(
            "The usage limit set in Polaris for this review is used up, so it was not started.",
            refusal.resetsAt
        );
    return warning("Reviews paused", [
        "Automatic reviews are paused in Polaris, so this one was not started."
    ]);
}

async function statusText(run: StatusRun): Promise<string> {
    const action = actionOfPrompt(run.prompt);
    const task = action && action !== "review" ? ACTION_NAMES[action] : null;
    // A mention may ask for anything, so it is not called a review.
    const asked = !action && run.trigger === "mention";
    if (run.state === "succeeded") {
        if (task) return `${task}: done.`;
        if (parseReport(run.report).review !== undefined) return "Review posted.";
        // A run can end well having decided there was nothing to say.
        return action === "review" || run.trigger.startsWith("pr.")
            ? "Review finished. No new review was posted."
            : "Run finished.";
    }
    if (run.state === "failed" && run.error?.startsWith(PLAN_LIMIT_MESSAGE)) {
        const reset = Date.parse(/resets at (\S+?)\.?$/.exec(run.error)?.[1] ?? "");
        return limitWarning(
            "The ChatGPT plan the review runs on has used up its limit.",
            Number.isNaN(reset) ? undefined : reset
        );
    }
    if (run.state === "failed" || run.state === "cancelled") {
        const ended = run.state === "failed" ? "failed" : "was cancelled";
        const what = task
            ? `${task} ${ended}.`
            : `The ${asked ? "request" : "review"} ${ended}.`;
        const why =
            publicRunReason(run.error, run.failureKind) ??
            (run.state === "failed" ? "The details are on the run in Polaris." : null);
        if (run.state === "failed" && why === RATE_LIMITED) return limitWarning(why);
        return why ? `${what} ${why}` : what;
    }
    if (run.state === "queued" && run.heldUntil) {
        const at = run.heldUntil.toISOString().slice(0, 16).replace("T", " ");
        return `Waiting for the model plan limit. The review starts at ${at} UTC.`;
    }
    // Claimed for a slot counts as started: the container can take minutes.
    if (run.state === "running" || run.startedAt)
        return task ? `${task}: in progress.` : `${asked ? "Request" : "Review"} in progress.`;
    const queued = task ? `${task}: queued.` : `${asked ? "Request" : "Review"} queued.`;
    return `${queued} It starts when there is room for it.`;
}

/** Writes to one pull request go one after another, or two could both find no
 *  comment and post one each. */
const writing = new Map<string, Promise<void>>();

/** The refusals newer than any run of their pull request, so an older run that
 *  ends afterwards does not write over them. */
const refused = new Map<string, { at: number; refusal: RunRefusal }>();
const MAX_REFUSED = 500;

async function modelName(slug: string): Promise<string> {
    const found = await getCatalogModel(slug).catch(() => null);
    return found?.name ?? slug;
}

async function write(fullName: string, number: number): Promise<void> {
    // Newest first; the older ones still hold the last review's findings.
    const runs: StatusRun[] = await prisma.agentRun.findMany({
        where: { execution: "server", prNumber: number, repo: { repoFullName: fullName } },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
            id: true,
            state: true,
            trigger: true,
            prompt: true,
            startedAt: true,
            createdAt: true,
            model: true,
            error: true,
            failureKind: true,
            report: true,
            heldUntil: true
        }
    });
    const run = runs[0];
    const key = `${fullName}#${number}`;
    let newer = refused.get(key);
    if (newer && run && run.createdAt.getTime() > newer.at) {
        refused.delete(key);
        newer = undefined;
    }
    const [owner, name] = fullName.split("/");
    if ((!run && !newer) || !owner || !name) return;
    const token = await github.githubAppInstallationToken(owner, {
        repositories: [name],
        permissions: { pull_requests: "write" }
    });
    if (!token) return;
    const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    const request = (path: string, init?: RequestInit) =>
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
        });
    const shown = newer ? null : run!;
    const open = shown?.state === "queued" || shown?.state === "running";
    const pull = await pullFacts(
        request,
        fullName,
        number,
        shown ? { id: shown.id, started: shown.startedAt !== null } : null
    );
    // The newest findings. Another run's are current only for the same head, are
    // named with their own commit otherwise, and are left out when it is unknown.
    const found = runs.find((one) => parseReport(one.report).review !== undefined);
    const latest = found && parseReport(found.report).review;
    const current =
        latest !== undefined &&
        (found!.id === shown?.id || (latest.commit !== undefined && latest.commit === pull?.head));
    const review = current || latest?.commit ? latest : undefined;
    const sections = [
        shown ? await statusText(shown) : await refusalText(newer!.refusal),
        shown ? progressBlock(parseReport(shown.report).progress, open) : null,
        review && !current
            ? `**Earlier review of ${code(review.commit!.slice(0, 7))}**, not of the current revision:`
            : null,
        ...reviewSections(review),
        actionBoxes({
            reviewId: review?.reviewId ?? 0,
            running: open ? actionOfPrompt(shown.prompt) : null
        }),
        detailsBlock({
            fullName,
            model: shown ? await modelName(shown.model) : null,
            runId: shown?.id ?? null,
            pull
        })
    ];
    await upsertMarkedComment({
        request,
        number,
        mark: RUN_STATUS_COMMENT_MARK,
        text: ["**Polaris review**", ...sections.filter(Boolean)].join("\n\n"),
        // A run that ended well where nothing was said, and left nothing to
        // show, speaks for itself.
        // A review that ended and said nothing says so.
        create:
            shown?.state !== "succeeded" ||
            review !== undefined ||
            shown.trigger.startsWith("pr.")
    });
}

async function queueWrite(fullName: string, number: number): Promise<void> {
    const key = `${fullName}#${number}`;
    const next = (writing.get(key) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => write(fullName, number));
    writing.set(key, next);
    try {
        await next;
    } finally {
        if (writing.get(key) === next) writing.delete(key);
    }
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
        await queueWrite(run.repo.repoFullName, run.prNumber);
    } catch (error) {
        console.error(`[agent-runs] run ${runId}: could not write its status comment:`, error);
    }
}

/** Say on the pull request that a server review was not started, and why.
 *  Never throws. */
export async function reportRunRefused(
    fullName: string,
    number: number,
    refusal: RunRefusal
): Promise<void> {
    try {
        const key = `${fullName}#${number}`;
        refused.delete(key);
        refused.set(key, { at: Date.now(), refusal });
        if (refused.size > MAX_REFUSED) refused.delete(refused.keys().next().value!);
        await queueWrite(fullName, number);
    } catch (error) {
        console.error(`[agent-runs] ${fullName}#${number}: could not write its status comment:`, error);
    }
}
