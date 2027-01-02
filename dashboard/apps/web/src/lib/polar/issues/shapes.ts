/**
 * An issue, whichever code host it came from: what a screen draws, what a
 * request may ask, and how each host's answer is read. Pure.
 */

import { z } from "zod";
import type * as core from "@polaris/core";

export type IssueHost = "github" | "gitlab" | "gitea" | "linear" | "jira";

/** A task tracker: read and commented here, the rest done on its own screen. */
export const isTracker = (host: IssueHost): boolean => host === "linear" || host === "jira";

export interface IssueSource {
    /** The repository's address, which is what a request names it by. */
    readonly url: string;
    readonly host: IssueHost;
    /** `owner/name`. */
    readonly name: string;
    /** The connected account a change is made as; null reads only. */
    readonly login: string | null;
}

export interface Issue {
    readonly number: number;
    /** What a tracker calls it ("ENG-12"), where a number is not its name. */
    readonly ref?: string;
    readonly title: string;
    readonly open: boolean;
    readonly author: string;
    readonly labels: readonly string[];
    readonly assignees: readonly string[];
    readonly comments: number;
    readonly updatedAt: string;
    /** On the host, or empty when it gave none worth linking. */
    readonly url: string;
}

export interface IssueComment {
    readonly author: string;
    readonly body: string;
    readonly at: string;
}

export interface IssueDetail extends Issue {
    readonly body: string;
    readonly thread: readonly IssueComment[];
    /** A pull request's alone: where it goes and the commit it is at. */
    readonly pull?: {
        readonly from: string;
        readonly into: string;
        readonly sha: string;
        readonly draft: boolean;
        readonly merged: boolean;
    };
}

/** What a list is of; a tracker has issues only. */
export const ISSUE_KINDS = ["issue", "pull"] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];

export const ISSUE_STATES = ["open", "closed", "all"] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

export const TITLE_MAX = 250;
export const BODY_MAX = 20_000;
export const PAGE_SIZE = 30;

const source = z.string().url().max(500);
const number = z.coerce.number().int().min(1).max(2_000_000_000);
const title = z.string().trim().min(1).max(TITLE_MAX);
const text = z.string().max(BODY_MAX);

export const issueQuerySchema = z.object({
    source,
    number: number.optional(),
    state: z.enum(ISSUE_STATES).default("open"),
    q: z.string().trim().max(200).default(""),
    kind: z.enum(ISSUE_KINDS).default("issue"),
    /** What is read of one pull request besides itself. */
    part: z.enum(["files", "checks", "statuses", "targets", "board"]).optional(),
    page: z.coerce.number().int().min(1).max(100).default(1)
});

export const issueChangeSchema = z.discriminatedUnion("op", [
    /** `target` is a tracker's team or project. */
    z
        .object({
            op: z.literal("create"),
            source,
            title,
            body: text,
            target: z.string().min(1).max(100).optional()
        })
        .strict(),
    /** A tracker's issue moved to one of its own states. */
    z
        .object({ op: z.literal("status"), source, number, status: z.string().min(1).max(100) })
        .strict(),
    /** A comment on one line of a pull request, as it was (`before`) or is. */
    z
        .object({
            op: z.literal("line"),
            source,
            number,
            sha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/i),
            path: z.string().min(1).max(1024),
            oldPath: z.string().min(1).max(1024),
            before: z.number().int().min(1).nullable(),
            after: z.number().int().min(1).nullable(),
            body: text.trim().min(1)
        })
        .strict(),
    z
        .object({
            op: z.literal("comment"),
            source,
            number,
            body: text.trim().min(1),
            kind: z.enum(ISSUE_KINDS).optional()
        })
        .strict(),
    z
        .object({
            op: z.literal("state"),
            source,
            number,
            open: z.boolean(),
            kind: z.enum(ISSUE_KINDS).optional()
        })
        .strict(),
    /** A pull request merged at the commit the person was looking at. */
    z
        .object({
            op: z.literal("merge"),
            source,
            number,
            sha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/i)
        })
        .strict(),
    z
        .object({
            op: z.literal("assignees"),
            source,
            number,
            assignees: z
                .array(z.string().trim().regex(/^[\w.-]{1,100}$/))
                .max(10)
        })
        .strict(),
    z
        .object({
            op: z.literal("labels"),
            source,
            number,
            labels: z.array(z.string().trim().min(1).max(100)).max(30)
        })
        .strict()
]);
export type IssueChange = z.infer<typeof issueChangeSchema>;

const loose = z.string().nullish().catch(null);
const person = z
    .object({ login: z.string().optional(), username: z.string().optional() })
    .nullish()
    .catch(null);
const label = z.union([z.string(), z.object({ name: z.string() })]);

/** The fields of an issue that GitHub, GitLab and Gitea each name their way. */
export const rawIssueSchema = z.object({
    number: z.number().int().optional(),
    iid: z.number().int().optional(),
    title: z.string(),
    state: z.string(),
    body: loose,
    description: loose,
    user: person,
    author: person,
    labels: z.array(label).nullish().catch([]),
    assignees: z.array(person).nullish().catch([]),
    comments: z.number().int().nullish().catch(0),
    user_notes_count: z.number().int().nullish().catch(0),
    updated_at: loose,
    html_url: loose,
    web_url: loose,
    pull_request: z.unknown().optional()
});

const branch = z.object({ ref: z.string(), sha: z.string().optional() }).nullish().catch(null);

/** A pull request as GitHub and Gitea name its parts, and GitLab its own. */
export const rawPullSchema = rawIssueSchema.extend({
    head: branch,
    base: branch,
    source_branch: loose,
    target_branch: loose,
    sha: loose,
    draft: z.boolean().nullish().catch(false),
    merged: z.boolean().nullish().catch(false),
    merged_at: loose
});

export function pullFrom(raw: z.infer<typeof rawPullSchema>): NonNullable<IssueDetail["pull"]> {
    return {
        from: raw.head?.ref ?? raw.source_branch ?? "",
        into: raw.base?.ref ?? raw.target_branch ?? "",
        sha: raw.head?.sha ?? raw.sha ?? "",
        draft: raw.draft === true,
        merged: raw.merged === true || raw.state === "merged" || !!raw.merged_at
    };
}
export type RawIssue = z.infer<typeof rawIssueSchema>;

export const rawCommentSchema = z.object({
    body: loose,
    user: person,
    author: person,
    created_at: loose,
    /** GitLab's own notes about what happened, which are not comments. */
    system: z.boolean().optional()
});
export type RawComment = z.infer<typeof rawCommentSchema>;

const nameOf = (who: z.infer<typeof person>): string => who?.login ?? who?.username ?? "";
const linked = (url: string | null | undefined) => (url?.startsWith("https://") ? url : "");

export function issueFrom(raw: RawIssue): Issue {
    return {
        number: raw.number ?? raw.iid ?? 0,
        title: raw.title,
        open: raw.state === "open" || raw.state === "opened",
        author: nameOf(raw.user ?? raw.author),
        labels: (raw.labels ?? []).map((each) => (typeof each === "string" ? each : each.name)),
        assignees: (raw.assignees ?? []).map(nameOf).filter(Boolean),
        comments: raw.comments ?? raw.user_notes_count ?? 0,
        updatedAt: raw.updated_at ?? "",
        url: linked(raw.html_url ?? raw.web_url)
    };
}

export function commentsFrom(raw: readonly RawComment[]): IssueComment[] {
    return raw
        .filter((each) => !each.system && each.body)
        .map((each) => ({
            author: nameOf(each.user ?? each.author),
            body: each.body!.slice(0, BODY_MAX),
            at: each.created_at ?? ""
        }));
}

/** A tracker's key as the number a request names it by. Stable, and checked
 *  for a second issue with the same one before anything is done with it. */
export function refNumber(ref: string): number {
    let hash = 2_166_136_261;
    for (const char of ref) hash = Math.imul(hash ^ char.charCodeAt(0), 16_777_619);
    return ((hash >>> 0) % 2_000_000_000) + 1;
}

export function issueFromTracker(issue: core.TrackerIssue): Issue {
    return {
        number: refNumber(issue.key),
        ref: issue.key,
        title: issue.title,
        open: issue.statusType !== "done" && issue.statusType !== "closed",
        author: "",
        labels: issue.status ? [issue.status] : [],
        assignees: issue.assignee ? [issue.assignee] : [],
        comments: 0,
        updatedAt: issue.updatedAt,
        url: linked(issue.url)
    };
}

/** A tracker's issues by the state each is in. */
export interface TrackerBoard {
    readonly source: IssueSource;
    /** The states with an issue in them, from not started to closed. */
    readonly columns: readonly string[];
    readonly cards: readonly Issue[];
    /** How many there are, when more than the cards here. */
    readonly total: number;
}

export const BOARD_MAX = 300;
const STAGES: readonly core.TaskStatusType[] = ["open", "active", "blocked", "done", "closed"];

/** The board of a tracker's issues, the last ones touched first. */
export function boardOf(
    source: IssueSource,
    issues: readonly core.TrackerIssue[],
    query: string
): TrackerBoard {
    const words = query.toLowerCase();
    const matching = issues
        .filter((issue) => `${issue.key} ${issue.title}`.toLowerCase().includes(words))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const shown = matching.slice(0, BOARD_MAX);
    const stage = new Map<string, number>();
    for (const issue of shown) {
        const at = STAGES.indexOf(issue.statusType);
        stage.set(issue.status, Math.min(at, stage.get(issue.status) ?? at));
    }
    return {
        source,
        columns: [...stage.keys()].sort(
            (a, b) => stage.get(a)! - stage.get(b)! || a.localeCompare(b)
        ),
        cards: shown.map(issueFromTracker),
        total: matching.length
    };
}

/** Words only: a qualifier typed here (`repo:`, `OR`) would widen a search past
 *  the repository, to anything the token can read. */
export function searchWords(query: string): string {
    return query
        .split(/\s+/)
        .filter((word) => word && !word.includes(":") && !/^(OR|AND|NOT)$/.test(word))
        .map((word) => word.replace(/["()]/g, ""))
        .filter(Boolean)
        .join(" ");
}
