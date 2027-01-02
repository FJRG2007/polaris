/**
 * Turning something that happened on GitHub into a run.
 *
 * All the trigger logic lives here rather than in the repository's workflow, so
 * changing a rule is a database write instead of a commit, and the rules can
 * never disagree with the screen that configured them.
 *
 * Two trust levels meet in this file and must not be confused. The event payload
 * is written by whoever opened the issue or the comment, so it decides only
 * *whether* a run happens; the instructions folded into the agent's prompt come
 * from the operator's automations and are read from the database. A mention is
 * the one case where a stranger's text reaches the agent as a request, which is
 * why the fork and author checks below exist and why a public repository's shell
 * has secrets filtered out of it by default.
 */

import { prisma } from "@polaris/db";
import { repoNewsOf } from "./repo-news";
import { dispatchRun } from "@/lib/agents/agent-dispatch";
import { considerFallback } from "@/lib/agents/agent-fallback";
import { githubAppInstallationToken } from "@/lib/github-service";
import { policyForRepo } from "@/lib/agents/agent-defaults-service";
import { agentRepoByFullName } from "@/lib/agents/agent-repo-service";
import { recordWebhookSeen } from "@/lib/code-review/webhook-seen";
import { deliveryRunId } from "@/lib/agents/delivery-run";
import { movedReviewWords } from "@/lib/code-review/review-words";
import type { RepoHappening } from "@/lib/automations/code-events";
import { isReviewRule, isReviewTrigger, REVIEW_MODE } from "@/lib/code-review/review-rule";
import { noticePullEvent } from "@/lib/agents/session-pull-notices";
import {
    mentionsThisHour,
    pushedFiles,
    reviewedPushes,
    reviewSettingsFor
} from "@/lib/agents/review-gate";
import { actionRun, isActionsComment, newlyTicked } from "@/lib/agents/review-actions";
import { startIssueSession } from "@/lib/agents/issue-sessions";
import {
    closeDeadServerRuns,
    finishAgentRun,
    sweepStaleRuns
} from "@/lib/agents/agent-run-service";
import {
    AGENT_WORKFLOW_PATH,
    AGENT_TRIGGER_LABELS,
    ALWAYS_ON_TRIGGER,
    policyAllowsTrigger,
    policyAllowsVisibility,
    mentionRefusal,
    pushWorthReview,
    reviewSkip,
    type AgentTrigger,
    type ReviewCandidate
} from "@polaris/core";

/** What a webhook boils down to, once the event's shape is out of the way. */
export interface Incident {
    trigger: AgentTrigger;
    /** The issue or pull request this concerns, when it concerns one. */
    issueNumber: number | null;
    prNumber: number | null;
    /** Who caused it, for the author condition and for ignoring ourselves. */
    actor: string;
    /** Labels currently on the issue, for the label condition. */
    labels: string[];
    /** The branch a pull request targets, for the branch condition. */
    branch: string | null;
    /** Whether the code involved comes from a fork, which decides whether a
     *  mention from a stranger runs at all. */
    fromFork: boolean;
    /** The text that named the app, when a mention is what happened. */
    body: string;
    /** The pull request as the review filters see it, when there is one. */
    pr: ReviewCandidate | null;
    /** A draft pull request was just marked ready for review. */
    readied: boolean;
    /** The review comment this one answers, when it is a reply in a review
     *  thread that does not name the app. Answered only if that comment is the
     *  app's own and replies are on. */
    replyTo: number | null;
}

/** Everything read out of a payload, all optional: it is untrusted input and a
 *  field missing must not take the webhook down. */
interface Payload {
    action?: string;
    /** The head before and after a `synchronize`. */
    before?: string;
    after?: string;
    repository?: { full_name?: string; default_branch?: string };
    sender?: { login?: string; type?: string };
    label?: { name?: string };
    issue?: {
        number?: number;
        body?: string;
        labels?: Array<{ name?: string }>;
        pull_request?: unknown;
    };
    comment?: {
        id?: number;
        updated_at?: string;
        body?: string;
        in_reply_to_id?: number;
        user?: { login?: string; type?: string };
    };
    changes?: { body?: { from?: string } };
    review?: { body?: string; state?: string };
    requested_reviewer?: { login?: string };
    pull_request?: {
        number?: number;
        title?: string;
        body?: string;
        draft?: boolean;
        merged?: boolean;
        user?: { login?: string };
        base?: { ref?: string };
        head?: { repo?: { full_name?: string }; sha?: string };
        labels?: Array<{ name?: string }>;
    };
    check_suite?: { conclusion?: string; pull_requests?: Array<{ number?: number }> };
    workflow_run?: { id?: number; conclusion?: string; status?: string; path?: string };
}

/**
 * Which trigger this event is, or null when it is not one.
 *
 * A mention wins over whatever else the event also is: somebody who wrote the
 * app's name in a comment asked for something specific, and running the
 * repository's generic "new pull request" rule instead would answer a different
 * question than the one they asked.
 */
function classify(event: string, payload: Payload, appHandle: string): Incident | null {
    const actor = payload.sender?.login ?? "";
    const labels = (payload.issue?.labels ?? payload.pull_request?.labels ?? [])
        .map((row) => row?.name ?? "")
        .filter(Boolean);
    // A comment on a pull request's conversation arrives as an issue's.
    const prNumber =
        payload.pull_request?.number ??
        (payload.issue?.pull_request ? (payload.issue.number ?? null) : null);
    const issueNumber = payload.issue?.number ?? prNumber;
    const branch = payload.pull_request?.base?.ref ?? null;
    const headRepo = payload.pull_request?.head?.repo?.full_name ?? null;
    // A pull request whose head repository GitHub no longer knows - a deleted
    // fork - is treated as a fork: nothing says the code is the repository's own.
    const fromFork = payload.pull_request
        ? !headRepo ||
          headRepo.toLowerCase() !== (payload.repository?.full_name ?? "").toLowerCase()
        : false;
    const pr: ReviewCandidate | null = payload.pull_request
        ? {
              draft: payload.pull_request.draft === true,
              title: payload.pull_request.title ?? "",
              author: payload.pull_request.user?.login ?? actor,
              baseBranch: branch,
              labels
          }
        : null;
    const base = {
        issueNumber,
        prNumber,
        actor,
        labels,
        branch,
        fromFork,
        pr,
        readied: false,
        replyTo: null
    };

    // A comment or a review body is newly authored by definition: the event IS
    // somebody writing it. An issue or pull request body is not - it stays on the
    // item for its whole life, so scanning it on every later `edited`, `labeled`,
    // `closed` or `synchronize` would re-run the same mention indefinitely. It is
    // only read on the events that create the item.
    const authored = payload.action === "opened" || payload.action === "reopened";
    // A comment or review is asked about once, when it is written: deleting it
    // is not asking again, and an edit only is when it is what added the name.
    const written =
        payload.action === "created" ||
        payload.action === "submitted" ||
        (payload.action === "edited" &&
            payload.changes?.body?.from !== undefined &&
            !mentions(payload.changes.body.from, appHandle));
    const mentionText = [
        ...(written ? [payload.comment?.body, payload.review?.body] : []),
        ...(authored ? [payload.issue?.body, payload.pull_request?.body] : [])
    ]
        .filter((text): text is string => typeof text === "string")
        .find((text) => mentions(text, appHandle));
    if (mentionText) return { ...base, trigger: ALWAYS_ON_TRIGGER, body: mentionText };

    // A reply in a review thread, without the app's name. Whether the thread is
    // the app's own needs GitHub, so it is settled by the handler.
    const replyTo = payload.comment?.in_reply_to_id;
    if (
        event === "pull_request_review_comment" &&
        payload.action === "created" &&
        typeof replyTo === "number" &&
        // Another bot replying in a thread is not somebody asking: two bots
        // that answer replies would keep each other going, paid by the run.
        payload.sender?.type !== "Bot"
    )
        return { ...base, trigger: ALWAYS_ON_TRIGGER, body: payload.comment?.body ?? "", replyTo };

    switch (event) {
        case "issues":
            if (payload.action === "opened")
                return { ...base, trigger: "issue.opened", body: payload.issue?.body ?? "" };
            if (payload.action === "labeled") {
                const added = payload.label?.name;
                return {
                    ...base,
                    trigger: "issue.labeled",
                    // The label that was just added is the one a rule is about, not
                    // whatever else is on the issue.
                    labels: added ? [added] : labels,
                    body: payload.issue?.body ?? ""
                };
            }
            return null;
        case "pull_request":
            if (payload.action === "opened" || payload.action === "reopened")
                return { ...base, trigger: "pr.opened", body: payload.pull_request?.body ?? "" };
            // A draft made ready is, to a bot that skips drafts, the pull request
            // arriving; whether it was already reviewed is the settings' call.
            if (payload.action === "ready_for_review")
                return {
                    ...base,
                    trigger: "pr.opened",
                    readied: true,
                    body: payload.pull_request?.body ?? ""
                };
            if (payload.action === "synchronize")
                return { ...base, trigger: "pr.updated", body: "" };
            // Closed unmerged is nothing to follow up on.
            if (payload.action === "closed")
                return payload.pull_request?.merged === true
                    ? { ...base, trigger: "pr.merged", body: payload.pull_request?.body ?? "" }
                    : null;
            return payload.action === "review_requested"
                ? { ...base, trigger: "pr.review_requested", body: "" }
                : null;
        case "pull_request_review":
            // An approval has nothing to address, so it is not a trigger.
            return payload.action === "submitted" && payload.review?.state !== "approved"
                ? { ...base, trigger: "pr.review_submitted", body: payload.review?.body ?? "" }
                : null;
        case "check_suite":
            return payload.action === "completed" && payload.check_suite?.conclusion === "failure"
                ? {
                      ...base,
                      trigger: "ci.failed",
                      prNumber: payload.check_suite?.pull_requests?.[0]?.number ?? null,
                      issueNumber: payload.check_suite?.pull_requests?.[0]?.number ?? null,
                      body: ""
                  }
                : null;
        default:
            return null;
    }
}

/**
 * Whether this text addresses the app.
 *
 * Matched on a word boundary so `@polaris-agent` does not fire on
 * `@polaris-agent-docs`, and case-insensitively because GitHub logins are.
 *
 * A slash after the handle is a team or a package scope (`@polaris/ui`), not the
 * app, and text in code is quoted rather than addressed - GitHub notifies
 * neither. A pull request body that named `@polaris/ui` in a code span used to
 * start a run for every pull request it opened.
 */
export function mentions(text: string, appHandle: string): boolean {
    if (!appHandle) return false;
    const prose = text
        .replace(/```[\s\S]*?(?:```|$)/g, " ")
        .replace(/`[^`\n]*`/g, " ")
        // Quoting what somebody said is not addressing the app.
        .replace(/^[ \t]*>.*$/gm, " ");
    const escaped = appHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`@${escaped}(?![A-Za-z0-9/-])`, "i").test(prose);
}

/** How much of a body is worth sending. Enough for any issue somebody actually
 *  wrote; the agent reads the rest with its own tools if it needs to. */
const MAX_BODY = 4000;

/**
 * What the agent is told happened.
 *
 * The whole webhook payload used to be the prompt, on the belief that the
 * runtime parsed it as a GitHub event. It does not: without an internal marker
 * it treats the prompt as plain text, so every run fed the model eight kilobytes
 * of JSON - the repository object, every API URL on it, the same user three
 * times - to say "somebody opened an issue called X". A two-line issue exceeded
 * a small model's context and the run died before doing anything.
 *
 * So it is a sentence and the text somebody wrote. Nothing is lost: the run is
 * pointed at the issue or pull request it concerns, and the agent has tools to
 * read the rest of it. This also holds for large models, which were paying for
 * those kilobytes on every run without them ever saying anything.
 */
export function describe(incident: Incident, repoFullName: string): string {
    const at =
        incident.prNumber !== null
            ? `pull request #${incident.prNumber}`
            : incident.issueNumber !== null
              ? `issue #${incident.issueNumber}`
              : "the repository";
    const lines = [
        `${AGENT_TRIGGER_LABELS[incident.trigger]} on ${at} in ${repoFullName}.`,
        incident.actor ? `Opened by @${incident.actor}.` : "",
        incident.branch ? `Targets branch ${incident.branch}.` : "",
        incident.labels.length > 0 ? `Labels: ${incident.labels.join(", ")}.` : ""
    ].filter(Boolean);

    // Untrusted text, and deliberately so: this is the thing the agent is being
    // asked about. It is fenced and labeled rather than blended into the
    // sentences above, so a body claiming to be an instruction reads as what it
    // is - somebody's issue text.
    const body = incident.body.trim();
    if (body) {
        lines.push("", "What it says:", "```", body.slice(0, MAX_BODY), "```");
    }
    return lines.join("\n");
}

/** A session's title from the issue or pull request it is about. */
function incidentTitle(payload: unknown, incident: Incident): string {
    const row = payload as { issue?: { title?: unknown }; pull_request?: { title?: unknown } };
    const title = row.issue?.title ?? row.pull_request?.title;
    if (typeof title === "string" && title.trim()) return title.trim();
    const number = incident.issueNumber ?? incident.prNumber;
    return number !== null ? `#${number}` : AGENT_TRIGGER_LABELS[incident.trigger];
}

/** Whether the operator's conditions let this incident through. */
function matches(
    condition: { labels: string[]; branches: string[]; authors: string[] },
    incident: Incident
): boolean {
    // Every list is a narrowing, and an empty one does not narrow. That is what an
    // empty form means, and reading it as "match nothing" would silently disable
    // the rule it belongs to.
    if (
        condition.labels.length > 0 &&
        !condition.labels.some((label) => incident.labels.includes(label))
    )
        return false;
    if (
        condition.branches.length > 0 &&
        (!incident.branch || !condition.branches.includes(incident.branch))
    )
        return false;
    if (condition.authors.length > 0 && !condition.authors.includes(incident.actor)) return false;
    return true;
}

function parseCondition(raw: string): { labels: string[]; branches: string[]; authors: string[] } {
    const empty = { labels: [], branches: [], authors: [] };
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return empty;
        const row = parsed as Record<string, unknown>;
        const list = (value: unknown): string[] =>
            Array.isArray(value)
                ? value.filter((entry): entry is string => typeof entry === "string")
                : [];
        return {
            labels: list(row.labels),
            branches: list(row.branches),
            authors: list(row.authors)
        };
    } catch {
        return empty;
    }
}

/** The reviews a push starts by itself. */
const PUSH_REVIEWS = ["pr.opened", "pr.updated"];

// i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
const SUPERSEDED = "Replaced by the review of a newer commit.";

/**
 * Handle one webhook.
 *
 * Returns the runs it started, which is what the route reports back. Anything
 * that does not concern an enabled repository is a no-op rather than an error:
 * the App's webhook carries every event for every repository it is installed on,
 * and most of them are not ours.
 */
export async function handleAgentWebhook(params: {
    event: string;
    payload: unknown;
    /** The App's own login, which is what people write to address it. Read from
     *  the Integration row rather than hardcoded, because every instance names its
     *  own App. */
    appHandle: string;
    /** GitHub's id for this delivery, so a retried one starts nothing twice. */
    delivery?: string | null;
}): Promise<string[]> {
    // Runs nothing ever reported back on would otherwise sit at `running` with a
    // live callback token. This is the regularly executing server path that
    // already touches the domain, so the sweep rides along rather than needing a
    // scheduler of its own. Deliberately not awaited: it must never delay or fail
    // the webhook it is hitching on.
    void sweepStaleRuns().catch(() => undefined);
    void closeDeadServerRuns().catch(() => undefined);

    const payload = params.payload as Payload;
    const repoFullName = payload.repository?.full_name;
    // Code review's settings tell "nothing arrives" from "nothing happened".
    void recordWebhookSeen(null);
    if (!repoFullName) return [];

    // A workflow finishing is the one event we send to ourselves that we must
    // read. It is how a run whose job failed, was canceled or was killed stops
    // saying "running", and its sender is our own App because our own dispatch
    // started it - so it has to be handled before the self-ignore below, which
    // used to swallow it and leave every failed run running until the six-hour
    // sweep while the Actions tab had said "failed" within the minute.
    if (params.event === "workflow_run") {
        // Their own workflows only: the agent's is read below.
        if (!isAgentWorkflowRun(payload.workflow_run)) void hearRepoNews(params, repoFullName);
        return closeOutWorkflowRun(payload);
    }

    // A session's pull request failing its checks, readied or merged is news to
    // whoever started the session. Before the self-ignore below, because that
    // pull request was opened by our own App. Not awaited, like the sweep.
    void noticePullEvent(params.event, params.payload);

    // A run's own comments and pushes come back as webhooks. Answering them is how
    // an agent ends up in a conversation with itself.
    if (payload.sender?.type === "Bot" && payload.sender.login?.startsWith(params.appHandle))
        return [];

    const repo = await agentRepoByFullName(repoFullName);
    if (!repo) return [];
    void recordWebhookSeen(repoFullName);
    if (params.event === "push") void hearRepoNews(params, repoFullName);

    // An edit of our own actions comment is a ticked box, never a mention.
    if (
        params.event === "issue_comment" &&
        payload.action === "edited" &&
        payload.comment?.user?.type === "Bot" &&
        payload.comment.user.login?.startsWith(params.appHandle) &&
        isActionsComment(payload.comment.body ?? "")
    )
        return runTickedActions(repo, payload, params.delivery ?? null);

    // What somebody answers a finding with is kept whether or not it starts
    // a run. Not awaited: the delivery does not wait on GitHub for it.
    if (params.event === "pull_request_review_comment" && payload.action === "created")
        void import("@/lib/code-review/reply-capture")
            .then(({ captureReply }) => captureReply(repo, params.payload))
            .catch((error: unknown) =>
                console.error("polaris: could not keep a reply to a finding:", error)
            );

    const incident = classify(params.event, payload, params.appHandle);
    if (!incident) return [];

    // Code from a fork is written by whoever opened the pull request. Running an
    // agent against it with the repository's own credentials is the case GitHub
    // warns about, and it is refused here rather than left to a per-repository
    // setting nobody would find.
    if (incident.fromFork) return [];

    // What the operator decided above this repository. The visibility switch is
    // checked on every event rather than only when the repository is added: a
    // repository that goes public is exactly the one somebody turned public
    // repositories off for, and it must stop running without anybody having to
    // notice and disable it by hand.
    const policy = await policyForRepo(repo.ownerId, repo);
    if (!policyAllowsVisibility(policy, repo.isPrivate)) return [];
    if (!policyAllowsTrigger(policy, incident.trigger)) return [];
    if (!(await reviewWanted(repo, incident, payload))) return [];

    // Automations listening for it hear it, whatever the rules below do.
    const trigger = incident.trigger;
    const happening = {
        repo,
        issueNumber: incident.issueNumber,
        prNumber: incident.prNumber,
        title: incidentTitle(params.payload, incident),
        actor: incident.actor,
        labels: incident.labels,
        branch: incident.branch,
        body: incident.body
    };
    const claim = (what: string) => deliveryRunId(params.delivery, repo.id, what);
    const announce = () =>
        trigger === "manual"
            ? Promise.resolve(false)
            : import("@/lib/automations/code-events").then(({ announceRepoEvent }) =>
                  announceRepoEvent({ ...happening, trigger }, params.delivery ?? null)
              );

    // A mention needs no rule: it is somebody addressing the app directly, and a
    // repository where that did nothing would look installed and be inert. On a
    // public repository that would also mean any stranger could spend the
    // operator's provider credits by commenting, so there it is limited to people
    // who can already write to the repository. On a private one, everybody who
    // can comment already has that access.
    if (incident.trigger === ALWAYS_ON_TRIGGER) {
        if (!(await mentionAnswered(repo, incident, payload, params.appHandle))) return [];
        // An automation that answers mentions answers this one instead of
        // the default run, as a mention rule aimed at a session used to.
        if (await announce()) return [];
        // A mention rule aimed at a session answers the mention with one
        // somebody can steer, rather than the run a mention otherwise starts.
        const steered = repo.automations.find(
            (row) => row.trigger === ALWAYS_ON_TRIGGER && row.target === "session"
        );
        if (steered) {
            const id = await startIssueSession({
                repo,
                issueNumber: incident.issueNumber,
                prNumber: incident.prNumber,
                title: incidentTitle(params.payload, incident),
                instructions: steered.instructions,
                described: describe(incident, repoFullName)
            });
            return id ? [id] : [];
        }
        const result = await dispatchRun({
            repo,
            id: claim("mention"),
            trigger: incident.trigger,
            prompt: describe(incident, repoFullName),
            mode: null,
            title: incidentTitle(params.payload, incident),
            issueNumber: incident.issueNumber,
            prNumber: incident.prNumber,
            headSha: payload.pull_request?.head?.sha ?? null
        });
        // A run a usage ceiling refused opened no row, so there is nothing for the
        // caller to report or follow.
        return result.runId ? [result.runId] : [];
    }

    await announce();
    const started: string[] = [];

    // The review itself. The gates above already read the repository's switch and
    // its review settings, so nothing else has to say yes: no rule, and no
    // automation somebody could delete.
    const head = payload.pull_request?.head?.sha ?? null;
    if (
        isReviewTrigger(trigger) &&
        incident.prNumber !== null &&
        !(await reviewedAlready(repo.id, incident.prNumber, head))
    ) {
        const review = await dispatchRun({
            repo,
            id: claim("review"),
            trigger,
            prompt: describe(incident, repoFullName),
            // A push reads what it changed since the last review; the run
            // reads everything when there is none.
            mode: trigger === "pr.updated" ? "IncrementalReview" : REVIEW_MODE,
            instructions: await reviewWords(repo, incident, { ...happening, trigger }),
            title: incidentTitle(params.payload, incident),
            issueNumber: incident.issueNumber,
            prNumber: incident.prNumber,
            // The commit reviewed, so the run reports on it and a newer push is told apart.
            headSha: head
        });
        if (review.runId) {
            started.push(review.runId);
            await supersedeReviews(repo.id, incident.prNumber, review.runId, head).catch(
                (error: unknown) =>
                    console.error("polaris: could not replace the older reviews:", error)
            );
        }
    }

    // A rule from when reviewing was one asks for what was just started.
    const rules = repo.automations.filter(
        (row) => row.trigger === incident.trigger && !isReviewRule(row)
    );
    const allowed = rules.filter((row) => matches(parseCondition(row.condition), incident));
    for (const rule of allowed) {
        // A rule aimed at a session opens one somebody can watch and steer,
        // rather than a run that answers once and is gone.
        if (rule.target === "session") {
            const id = await startIssueSession({
                repo,
                issueNumber: incident.issueNumber,
                prNumber: incident.prNumber,
                title: incidentTitle(params.payload, incident),
                instructions: rule.instructions,
                described: describe(incident, repoFullName)
            });
            if (id) started.push(id);
            continue;
        }
        const result = await dispatchRun({
            repo,
            id: claim(`rule:${rule.id}`),
            trigger: incident.trigger,
            // What happened, in a sentence, plus what somebody wrote. The
            // operator's instructions reach the run separately, through
            // run-context.
            prompt: describe(incident, repoFullName),
            mode: rule.mode,
            title: incidentTitle(params.payload, incident),
            issueNumber: incident.issueNumber,
            prNumber: incident.prNumber,
            headSha: payload.pull_request?.head?.sha ?? null
        });
        if (result.runId) started.push(result.runId);
    }
    return started;
}

/** Whether this commit of the pull request already has its review: one webhook
 *  per push is not promised. A failed one may be asked again. */
async function reviewedAlready(
    repoId: string,
    prNumber: number,
    headSha: string | null
): Promise<boolean> {
    if (!headSha) return false;
    const count = await prisma.agentRun.count({
        where: {
            repoId,
            prNumber,
            headSha,
            trigger: { in: PUSH_REVIEWS },
            state: { in: ["queued", "running", "succeeded"] }
        }
    });
    return count > 0;
}

/**
 * A newer push replaces the review of the commit before it, waiting or running:
 * left to finish, it would post about code that is no longer the pull request.
 * Past a few in a row the one running is let finish, or a branch pushed to
 * every few minutes would never get a review at all.
 */
async function supersedeReviews(
    repoId: string,
    prNumber: number,
    keep: string,
    headSha: string | null
): Promise<void> {
    const older = await prisma.agentRun.findMany({
        where: {
            repoId,
            prNumber,
            id: { not: keep },
            execution: "server",
            state: { in: ["queued", "running"] },
            trigger: { in: PUSH_REVIEWS },
            ...(headSha ? { NOT: { headSha } } : {})
        },
        select: { id: true, startedAt: true },
        take: 20
    });
    const spared = older.some((run) => run.startedAt) && (await lastReviewsDropped(repoId, prNumber));
    for (const run of older) {
        if (run.startedAt && spared) continue;
        await finishAgentRun(run.id, { state: "cancelled", error: SUPERSEDED });
        if (!run.startedAt) continue;
        const { stopServerRun } = await import("@/lib/agents/agent-server-executor");
        await stopServerRun(run.id);
    }
}

/** Started reviews dropped in a row before the next one is let finish. */
const DROPPED_IN_A_ROW = 2;

/** Whether the last started reviews of a pull request were all dropped for a
 *  newer push, none of them getting to say anything. */
async function lastReviewsDropped(repoId: string, prNumber: number): Promise<boolean> {
    const last = await prisma.agentRun.findMany({
        where: {
            repoId,
            prNumber,
            trigger: { in: PUSH_REVIEWS },
            startedAt: { not: null },
            state: { in: ["succeeded", "failed", "cancelled"] }
        },
        orderBy: { createdAt: "desc" },
        select: { error: true },
        take: DROPPED_IN_A_ROW
    });
    return last.length === DROPPED_IN_A_ROW && last.every((run) => run.error === SUPERSEDED);
}

/**
 * What old review rules ask this review to look at: the ones still on the
 * repository, then the ones that became automations. The review starts without
 * the latter when they cannot be read.
 */
async function reviewWords(
    repo: NonNullable<Awaited<ReturnType<typeof agentRepoByFullName>>>,
    incident: Incident,
    happening: RepoHappening
): Promise<string> {
    const kept = repo.automations
        .filter(
            (row) =>
                row.trigger === incident.trigger &&
                isReviewRule(row) &&
                matches(parseCondition(row.condition), incident)
        )
        .map((row) => row.instructions.trim());
    const moved = await import("@/lib/automations/code-events")
        .then(({ repoEvent }) => movedReviewWords(repo, repoEvent(happening)))
        .catch((error) => {
            console.error("polaris: could not read what the review automations ask for:", error);
            return [];
        });
    return [...new Set([...kept, ...moved])].filter(Boolean).join("\n\n");
}

/**
 * Start what the boxes ticked in this edit ask for. Somebody who can write to
 * the repository only: GitHub lets nobody else tick them, and it is asked again
 * here because the run pushes to the branch.
 */
async function runTickedActions(
    repo: NonNullable<Awaited<ReturnType<typeof agentRepoByFullName>>>,
    payload: Payload,
    delivery: string | null
): Promise<string[]> {
    const actor = payload.sender?.login ?? "";
    const prNumber = payload.issue?.pull_request ? payload.issue.number : undefined;
    const before = payload.changes?.body?.from;
    if (!prNumber || before === undefined) return [];
    const ticked = newlyTicked(before, payload.comment?.body ?? "");
    if (ticked.length === 0) return [];
    const policy = await policyForRepo(repo.ownerId, repo);
    if (!policyAllowsVisibility(policy, repo.isPrivate)) return [];
    if (!(await canWriteToRepo(repo.repoFullName, actor))) return [];
    // A box must not run an agent on a fork's code with this repository's
    // credentials, as no other event does.
    if (!(await ownBranch(repo.repoFullName, prNumber))) return [];

    // A delivery can arrive twice, at two processes: each box it ticked is
    // claimed with the run's row. Another edit is another request.
    const edit = delivery ?? `${payload.comment?.id}@${payload.comment?.updated_at}`;
    const started: string[] = [];
    for (const one of ticked) {
        const run = actionRun(one, prNumber, repo.repoFullName, actor);
        const result = await dispatchRun({
            repo,
            id: deliveryRunId(delivery, repo.id, `action:${one.action}:${one.reviewId}`),
            trigger: ALWAYS_ON_TRIGGER,
            prompt: run.prompt,
            mode: run.mode,
            issueNumber: prNumber,
            prNumber,
            dispatchKey: `${repo.id}:${edit}:${one.action}`
        });
        if (result.runId) started.push(result.runId);
    }
    return started;
}

/** Whether the pull request's branch is this repository's own, not a fork's. */
async function ownBranch(repoFullName: string, number: number): Promise<boolean> {
    const [owner, repo] = repoFullName.split("/");
    const token = await githubAppInstallationToken(owner).catch(() => null);
    if (!token) return false;
    try {
        const response = await fetch(
            `https://api.github.com/repos/${owner}/${repo}/pulls/${number}`,
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: "application/vnd.github+json",
                    "User-Agent": "polaris",
                    "X-GitHub-Api-Version": "2022-11-28"
                },
                cache: "no-store"
            }
        );
        if (!response.ok) return false;
        const body = (await response.json()) as { head?: { repo?: { full_name?: string } | null } };
        return body.head?.repo?.full_name?.toLowerCase() === repoFullName.toLowerCase();
    } catch {
        return false;
    }
}

/**
 * Whether a pull request event nobody asked for starts a review, by the review
 * settings in force: drafts, branches, labels, titles, authors, and whether new
 * pushes are reviewed and how many times. Anything else passes untouched.
 */
async function reviewWanted(
    repo: {
        id: string;
        ownerId: string;
        repoFullName: string;
        review: string | null;
        skippedPrs: number[];
    },
    incident: Incident,
    payload: Payload
): Promise<boolean> {
    if (incident.trigger !== "pr.opened" && incident.trigger !== "pr.updated") return true;
    // Paused from the Pull requests page. A mention or a hand-started review
    // still runs: that is somebody asking.
    if (incident.prNumber !== null && repo.skippedPrs.includes(incident.prNumber)) return false;
    if (!incident.pr) return true;
    const settings = await reviewSettingsFor(repo, {
        defaultBranch: payload.repository?.default_branch ?? null,
        head: payload.pull_request?.head?.sha ?? null
    });
    if (incident.trigger === "pr.updated" && !settings.incremental) return false;
    // Reviewed as a draft already, so being made ready is not new.
    if (incident.readied && settings.drafts) return false;
    if (reviewSkip(settings, incident.pr)) return false;
    if (
        incident.trigger === "pr.updated" &&
        settings.pauseAfter > 0 &&
        incident.prNumber !== null
    ) {
        if ((await reviewedPushes(repo.id, incident.prNumber)) >= settings.pauseAfter) return false;
    }
    // Smart detect: a push that changed too little to matter waits for the next
    // one. A push GitHub will not describe is reviewed rather than skipped.
    if (
        incident.trigger === "pr.updated" &&
        settings.pushMode === "smart" &&
        payload.before &&
        payload.after
    ) {
        const pushed = await pushedFiles(repo.repoFullName, payload.before, payload.after);
        if (pushed && !pushWorthReview(pushed.files, settings.pathFilters, pushed.truncated))
            return false;
    }
    return true;
}

/**
 * Whether a mention - or a reply in one of the app's own review threads - is
 * answered: not from somebody on the ignore list, from a person who can write
 * to a public repository unless strangers are allowed, and under the hourly
 * limit. A reply in a thread is answered only when replies are on and the
 * comment it answers is the app's.
 */
async function mentionAnswered(
    repo: {
        id: string;
        ownerId: string;
        repoFullName: string;
        review: string | null;
        isPrivate: boolean;
    },
    incident: Incident,
    payload: Payload,
    appHandle: string
): Promise<boolean> {
    const settings = await reviewSettingsFor(repo, {
        defaultBranch: payload.repository?.default_branch ?? null,
        head: payload.pull_request?.head?.sha ?? null
    });
    if (incident.replyTo !== null) {
        if (!settings.autoReply) return false;
        if (!(await repliesToApp(repo.repoFullName, incident.replyTo, appHandle))) return false;
    }
    const base = {
        actor: incident.actor,
        publicRepo: !repo.isPrivate,
        canWrite: null,
        answeredThisHour: 0
    };
    // The cheap refusal first, so an ignored login never costs a GitHub call.
    if (mentionRefusal(settings, { ...base, publicRepo: false }) === "ignored") return false;
    const canWrite =
        base.publicRepo && !settings.mentionsFromAnyone
            ? await canWriteToRepo(repo.repoFullName, incident.actor)
            : null;
    const answeredThisHour = settings.mentionsPerHour > 0 ? await mentionsThisHour(repo.id) : 0;
    return mentionRefusal(settings, { ...base, canWrite, answeredThisHour }) === null;
}

/** Whether review comment `id` was written by the app. A failure answers no. */
async function repliesToApp(repoFullName: string, id: number, appHandle: string): Promise<boolean> {
    if (!appHandle) return false;
    const [owner, repo] = repoFullName.split("/");
    const token = await githubAppInstallationToken(owner).catch(() => null);
    if (!token) return false;
    try {
        const response = await fetch(
            `https://api.github.com/repos/${owner}/${repo}/pulls/comments/${encodeURIComponent(String(id))}`,
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: "application/vnd.github+json",
                    "User-Agent": "polaris",
                    "X-GitHub-Api-Version": "2022-11-28"
                },
                cache: "no-store"
            }
        );
        if (!response.ok) return false;
        const body = (await response.json()) as { user?: { login?: string; type?: string } };
        return body.user?.type === "Bot" && (body.user.login ?? "").startsWith(appHandle);
    } catch {
        return false;
    }
}

/**
 * Whether this person can already write to the repository.
 *
 * Asked of GitHub rather than inferred, and a failure answers no: the whole point
 * is to keep a stranger from starting runs on a public repository, and treating
 * an unreachable API as permission would defeat it on exactly the transient
 * failure somebody could provoke.
 */
async function canWriteToRepo(repoFullName: string, actor: string): Promise<boolean> {
    if (!actor) return false;
    const [owner, repo] = repoFullName.split("/");
    const token = await githubAppInstallationToken(owner).catch(() => null);
    if (!token) return false;
    try {
        const response = await fetch(
            `https://api.github.com/repos/${owner}/${repo}/collaborators/${encodeURIComponent(actor)}/permission`,
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: "application/vnd.github+json",
                    "User-Agent": "polaris",
                    "X-GitHub-Api-Version": "2022-11-28"
                },
                cache: "no-store"
            }
        );
        if (!response.ok) return false;
        const body = (await response.json()) as { permission?: string };
        return (
            body.permission === "write" ||
            body.permission === "admin" ||
            body.permission === "maintain"
        );
    } catch {
        return false;
    }
}

/** Whether a finished workflow is the agent's own, by the file it ran from. */
export function isAgentWorkflowRun(workflowRun: { path?: string } | undefined): boolean {
    return (workflowRun?.path ?? "").split("@")[0] === AGENT_WORKFLOW_PATH;
}

/** Tell automations about a push or a failed workflow. Never fails the delivery. */
async function hearRepoNews(
    params: { event: string; payload: unknown; delivery?: string | null },
    repoFullName: string
): Promise<void> {
    const news = repoNewsOf(params.event, params.payload);
    if (!news) return;
    try {
        const repo = await agentRepoByFullName(repoFullName);
        if (!repo) return;
        const policy = await policyForRepo(repo.ownerId, repo);
        if (!policyAllowsVisibility(policy, repo.isPrivate)) return;
        const { announceRepoNews } = await import("@/lib/automations/code-events");
        await announceRepoNews(repo, news, params.delivery ?? null);
    } catch (error) {
        console.error("polaris: could not tell automations about a repository event:", error);
    }
}

/**
 * What a finished workflow means for its run.
 *
 * The job's conclusion is not the whole truth: a job can end green while the
 * run inside it failed - the model refused the call, the review was never
 * posted - and the runtime says so on the row before the job ends. A run that
 * reported a failure is failed whatever the conclusion, so the screen and the
 * bell never call it a success. Pure.
 */
export function runOutcome(
    conclusion: string | null | undefined,
    reported: { error: string | null; failureKind: string | null }
): "succeeded" | "failed" | "cancelled" {
    if (conclusion === "cancelled") return "cancelled";
    if (conclusion !== "success") return "failed";
    return reported.error || reported.failureKind ? "failed" : "succeeded";
}

/**
 * Close out a run whose workflow has finished.
 *
 * The runtime reports its own outcome, but a job that was canceled, killed or
 * never started reports nothing at all. This is the webhook that covers those,
 * and it is why a run does not sit at "running" until the sweep notices it hours
 * later.
 *
 * The id is only recorded once the runtime asks for its run context, which is
 * the *second* thing a job does - it downloads the runtime first. A job that
 * died before that has no id recorded and used to match nothing here, so the run
 * sat at "queued" for the six hours until the stale sweep, while the Actions tab
 * had said "failed" within a minute. The fallback below claims the oldest run on
 * that repository that no job has identified itself as, which is the same rule
 * `runForRepository` uses to hand a job its context.
 */
async function closeOutWorkflowRun(payload: Payload): Promise<string[]> {
    const githubRunId = payload.workflow_run?.id;
    if (!githubRunId || payload.workflow_run?.status !== "completed") return [];
    // GitHub sends this for every workflow in the repository. Another one - a
    // pull request's own CI - finishing first used to be taken for the agent's
    // job by the fallback below: the run was closed with that workflow's
    // conclusion, the bell said "succeeded", and the real job was then refused
    // as "not a recognized run" because its row was no longer open.
    if (!isAgentWorkflowRun(payload.workflow_run)) return [];

    const open = { state: { in: ["queued", "running"] } };
    const repoFullName = payload.repository?.full_name;
    const run =
        (await prisma.agentRun.findFirst({
            where: { ...open, githubRunId: String(githubRunId) },
            select: { id: true, error: true, failureKind: true }
        })) ??
        (repoFullName
            ? await prisma.agentRun.findFirst({
                  // Only a run that never said which job it was. One that did is
                  // matched above, and claiming it here would close out somebody
                  // else's job.
                  where: {
                      ...open,
                      githubRunId: null,
                      heldUntil: null,
                      execution: { not: "server" },
                      repo: { repoFullName }
                  },
                  orderBy: { createdAt: "asc" },
                  select: { id: true, error: true, failureKind: true }
              })
            : null);
    if (!run) return [];

    const conclusion = payload.workflow_run?.conclusion;
    const state = runOutcome(conclusion, run);
    // A run that got far enough to work out why it failed has already reported
    // it, and that is the reason worth keeping. This webhook only ever knows
    // that the job ended badly, so it fills in for the failures that never got
    // to say anything - a canceled runner, an image that would not start.
    await finishAgentRun(run.id, {
        state,
        error:
            state !== "failed"
                ? null
                : (run.error ??
                  (conclusion === "success"
                      ? // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
                        "The run reported a failure without saying why. Its log is on the run in GitHub Actions."
                      : // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
                        `The workflow finished as ${conclusion ?? "failed"}. Its log is on the run in GitHub Actions.`)),
        // Already recorded by the run's own report, where there was one. Passing
        // it back keeps `finishAgentRun` from clearing it, which would leave the
        // fallback with nothing to decide on.
        failureKind: state === "failed" ? run.failureKind : null
    });

    // Only when the provider refused - `considerFallback` reads the kind and
    // returns immediately for everything else. Best-effort: this is a webhook,
    // and a retry that could not be dispatched must not make GitHub think the
    // delivery failed and send it again.
    if (state === "failed") {
        await considerFallback(run.id).catch((error) =>
            console.error("polaris: fallback dispatch failed:", error)
        );
    }
    return [run.id];
}
