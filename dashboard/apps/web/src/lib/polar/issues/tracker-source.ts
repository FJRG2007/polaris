/**
 * A tracker the person connected for their tasks (Linear, Jira), read in the
 * issues screen through the same shape as a code host's. Their own key, so the
 * tracker decides what they see. Read and comment; server-only.
 */

import * as shapes from "./shapes";
import { prisma } from "@polaris/db";
import type * as core from "@polaris/core";
import { credentialFor } from "@/lib/tasks/trackers/service";
import { trackerClient, type TrackerClient } from "@/lib/tasks/trackers/providers";

export const TRACKER_SCHEME = "tracker:";
/** A tracker is read whole, so one reading serves its pages and searches. */
const KEPT_MS = 30_000;

const kept = new Map<string, { at: number; issues: Promise<core.TrackerIssue[]> }>();

const HOST = { linear: "linear", jira: "jira" } as const;

export async function trackerSources(
    userId: string
): Promise<{ url: string; name: string; host: shapes.IssueHost }[]> {
    const rows = await prisma.taskTracker.findMany({
        where: { ownerId: userId, enabled: true },
        select: { id: true, label: true, provider: true },
        orderBy: { createdAt: "asc" },
        take: 50
    });
    return rows.flatMap((row) => {
        const host = HOST[row.provider as keyof typeof HOST];
        return host
            ? [{ url: `${TRACKER_SCHEME}${row.id}`, name: row.label || row.provider, host }]
            : [];
    });
}

interface Tracker {
    readonly id: string;
    readonly source: shapes.IssueSource;
    readonly client: TrackerClient;
}

/** The tracker behind an address, only when it is this person's own. */
async function trackerFor(userId: string, url: string): Promise<Tracker | null> {
    const id = url.slice(TRACKER_SCHEME.length);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const row = await prisma.taskTracker.findFirst({
        where: { id, ownerId: userId, enabled: true },
        select: { label: true, provider: true }
    });
    const host = row ? HOST[row.provider as keyof typeof HOST] : undefined;
    if (!row || !host) return null;
    const credential = await credentialFor(id);
    if (!credential) return null;
    return {
        id,
        source: { url, host, name: row.label || row.provider, login: row.label || row.provider },
        client: trackerClient(credential)
    };
}

function issuesOf(tracker: Tracker): Promise<core.TrackerIssue[]> {
    const now = Date.now();
    for (const [id, entry] of kept) if (now - entry.at > KEPT_MS) kept.delete(id);
    const found = kept.get(tracker.id);
    if (found) return found.issues;
    const issues = tracker.client.issues();
    kept.set(tracker.id, { at: now, issues });
    issues.catch(() => kept.delete(tracker.id));
    return issues;
}

/** The issue a number stands for; none when two keys share it. */
async function find(tracker: Tracker, number: number): Promise<core.TrackerIssue | null> {
    const found = (await issuesOf(tracker)).filter(
        (issue) => shapes.refNumber(issue.key) === number
    );
    return found.length === 1 ? found[0]! : null;
}

export async function listTrackerIssues(
    userId: string,
    input: { source: string; state: shapes.IssueState; q: string; page: number }
): Promise<{ source: shapes.IssueSource; items: shapes.Issue[]; more: boolean } | null> {
    const tracker = await trackerFor(userId, input.source);
    if (!tracker) return null;
    const words = input.q.toLowerCase();
    const matching = (await issuesOf(tracker))
        .map(shapes.issueFromTracker)
        .filter(
            (issue) =>
                (input.state === "all" || issue.open === (input.state === "open")) &&
                (!words || `${issue.ref} ${issue.title}`.toLowerCase().includes(words))
        );
    const start = (input.page - 1) * shapes.PAGE_SIZE;
    return {
        source: tracker.source,
        items: matching.slice(start, start + shapes.PAGE_SIZE),
        more: matching.length > start + shapes.PAGE_SIZE
    };
}

export async function readTrackerIssue(
    userId: string,
    url: string,
    number: number
): Promise<{ source: shapes.IssueSource; issue: shapes.IssueDetail } | null> {
    const tracker = await trackerFor(userId, url);
    if (!tracker) return null;
    const issue = await find(tracker, number);
    if (!issue) return null;
    const thread = await tracker.client.comments({ id: issue.id, key: issue.key });
    return {
        source: tracker.source,
        issue: {
            ...shapes.issueFromTracker(issue),
            comments: thread.length,
            body: issue.description.slice(0, shapes.BODY_MAX),
            thread
        }
    };
}

export async function trackerBoard(
    userId: string,
    url: string,
    q: string
): Promise<shapes.TrackerBoard | null> {
    const tracker = await trackerFor(userId, url);
    return tracker ? shapes.boardOf(tracker.source, await issuesOf(tracker), q) : null;
}

export async function trackerTargets(
    userId: string,
    url: string
): Promise<{ targets: { id: string; name: string }[] } | null> {
    const tracker = await trackerFor(userId, url);
    return tracker ? { targets: await tracker.client.targets() } : null;
}

export async function trackerStatuses(
    userId: string,
    url: string,
    number: number
): Promise<{ statuses: string[] } | null> {
    const tracker = await trackerFor(userId, url);
    if (!tracker) return null;
    const issue = await find(tracker, number);
    return issue
        ? { statuses: await tracker.client.statuses({ id: issue.id, key: issue.key }) }
        : null;
}

/** Filing, commenting and moving between states; the rest is the tracker's screen. */
export async function changeTrackerIssue(
    userId: string,
    change: shapes.IssueChange
): Promise<{ number: number } | null> {
    if (change.op !== "comment" && change.op !== "create" && change.op !== "status") return null;
    const tracker = await trackerFor(userId, change.source);
    if (!tracker) return null;
    // What was read before this change no longer says how things are.
    kept.delete(tracker.id);
    if (change.op === "create") {
        const targets = await tracker.client.targets();
        const target = change.target ?? (targets.length === 1 ? targets[0]!.id : "");
        if (!targets.some((each) => each.id === target)) return null;
        return { number: shapes.refNumber(await tracker.client.create(target, change.title, change.body)) };
    }
    const issue = await find(tracker, change.number);
    if (!issue) return null;
    const at = { id: issue.id, key: issue.key };
    if (change.op === "comment") await tracker.client.comment(at, change.body);
    else await tracker.client.setStatus(at, change.status);
    kept.delete(tracker.id);
    return { number: change.number };
}
