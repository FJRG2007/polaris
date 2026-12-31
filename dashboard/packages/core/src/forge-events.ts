/**
 * Each forge's webhook delivery read into one event shape. Payloads are
 * untrusted: every field is read through a schema, and a delivery that does not
 * fit is nothing rather than a guess.
 */

import { z } from "zod";
import type { ForgeEvent, ForgeKind, ForgePull, PullAction } from "./forge-pipelines.js";

export interface ForgeDelivery {
    /** The forge's own name for the event, from its header. */
    readonly event: string;
    readonly payload: unknown;
}

const ZERO = /^0+$/;
const sha = z.string().regex(/^[0-9a-f]{7,64}$/i);
/** A ref handed to git on the machine: nothing that reads as an option. */
const ref = z
    .string()
    .min(1)
    .max(250)
    .regex(/^[^-\s~^:?*[\\][^\s~^:?*[\\]*$/);
const text = z.string().max(65536);
const id = z.union([z.number().int(), z.string().max(100)]).transform(String);
const count = z.number().int().positive();

/** GitLab and GitHub stop listing commits around this, so the files are unknown. */
const COMMIT_LIST_MAX = 20;

const commits = z
    .array(
        z.object({
            added: z.array(z.string()).optional(),
            modified: z.array(z.string()).optional(),
            removed: z.array(z.string()).optional()
        })
    )
    .optional();

function filesOf(list: z.infer<typeof commits>, total: number | undefined): string[] | null {
    if (!list || list.length === 0 || list.length >= COMMIT_LIST_MAX) return null;
    if (total !== undefined && total > list.length) return null;
    if (list.every((c) => !c.added && !c.modified && !c.removed)) return null;
    const all = list.flatMap((c) => [
        ...(c.added ?? []),
        ...(c.modified ?? []),
        ...(c.removed ?? [])
    ]);
    return [...new Set(all)];
}

function refPush(
    full: string,
    head: string,
    actor: string,
    files: string[] | null
): ForgeEvent | null {
    const match = /^refs\/(heads|tags)\/(.+)$/.exec(full);
    // A zero commit is a deletion, which has nothing to run.
    if (!match || ZERO.test(head)) return null;
    const name = ref.safeParse(match[2]);
    if (!name.success || !sha.safeParse(head).success) return null;
    return {
        kind: "push",
        ref: { type: match[1] === "tags" ? "tag" : "branch", name: name.data },
        sha: head,
        files,
        actor
    };
}

/* GitHub, and Gitea and Forgejo, which speak its shape. */

const hubRepo = z.object({ full_name: z.string() }).nullable();
const hubSender = z.object({ login: z.string().max(100), id });

const hubPush = z.object({
    ref: z.string().max(300),
    after: z.string().max(64),
    commits,
    total_commits: z.number().optional(),
    sender: hubSender
});

const hubCreate = z.object({ ref, ref_type: z.string(), sha, sender: hubSender });

const hubPull = z.object({
    action: z.string(),
    number: count,
    pull_request: z.object({
        draft: z.boolean().optional(),
        merged: z.boolean().nullable().optional(),
        merge_commit_sha: z.string().nullable().optional(),
        labels: z.array(z.object({ name: z.string() })).nullable().optional(),
        base: z.object({ ref, repo: hubRepo }),
        head: z.object({ ref, sha, repo: hubRepo })
    }),
    label: z.object({ name: z.string() }).optional(),
    sender: hubSender
});

const hubComment = z.object({
    action: z.string(),
    issue: z.object({ number: count, pull_request: z.unknown().optional() }),
    is_pull: z.boolean().optional(),
    comment: z.object({ id, body: text }),
    sender: hubSender
});

const hubQueue = z.object({
    action: z.string(),
    merge_group: z.object({ head_sha: sha, head_ref: z.string(), base_ref: z.string() }),
    sender: hubSender
});

const HUB_ACTIONS: Readonly<Record<string, PullAction>> = {
    opened: "opened",
    reopened: "opened",
    synchronize: "pushed",
    // Gitea and Forgejo spell it in the past tense.
    synchronized: "pushed",
    ready_for_review: "ready",
    labeled: "labeled",
    // Gitea does not say which label changed, only what is on it now.
    label_updated: "labeled",
    closed: "closed"
};

function hubEvent({ event, payload }: ForgeDelivery): ForgeEvent | null {
    if (event === "push") {
        const parsed = hubPush.safeParse(payload);
        if (!parsed.success) return null;
        const { ref: full, after, sender, total_commits } = parsed.data;
        const files = filesOf(parsed.data.commits, total_commits);
        return refPush(full, after, sender.login, files);
    }
    // Gitea announces a new tag as a created ref rather than a push.
    if (event === "create") {
        const parsed = hubCreate.safeParse(payload);
        if (!parsed.success || parsed.data.ref_type !== "tag") return null;
        const { ref: name, sha: head, sender } = parsed.data;
        return refPush(`refs/tags/${name}`, head, sender.login, null);
    }
    if (event.startsWith("pull_request") && !/comment|review_/.test(event)) {
        const parsed = hubPull.safeParse(payload);
        if (!parsed.success) return null;
        const { number, pull_request: pull, label, sender } = parsed.data;
        let action = HUB_ACTIONS[parsed.data.action];
        if (!action) return null;
        if (action === "closed" && pull.merged) action = "merged";
        const merged = action === "merged" && sha.safeParse(pull.merge_commit_sha).success;
        return {
            kind: "pull",
            action,
            number,
            draft: pull.draft === true,
            labels: label ? [label.name] : (pull.labels ?? []).map((entry) => entry.name),
            baseBranch: pull.base.ref,
            headBranch: pull.head.ref,
            sha: merged ? (pull.merge_commit_sha as string) : pull.head.sha,
            // A merged change is the repository's own code, whoever wrote it. A
            // deleted source repository cannot be told apart from a fork.
            fork: action !== "merged" && pull.head.repo?.full_name !== pull.base.repo?.full_name,
            actor: sender.login,
            actorId: sender.id
        };
    }
    if (event === "issue_comment" || event === "pull_request_comment") {
        const parsed = hubComment.safeParse(payload);
        if (!parsed.success || parsed.data.action !== "created") return null;
        const { issue, comment, sender, is_pull } = parsed.data;
        if (!issue.pull_request && !is_pull) return null;
        return {
            kind: "comment",
            number: issue.number,
            commentId: comment.id,
            body: comment.body,
            actor: sender.login,
            actorId: sender.id
        };
    }
    if (event === "merge_group") {
        const parsed = hubQueue.safeParse(payload);
        if (!parsed.success || parsed.data.action !== "checks_requested") return null;
        const group = parsed.data.merge_group;
        const name = ref.safeParse(group.head_ref);
        if (!name.success) return null;
        return {
            kind: "merge-queue",
            ref: name.data,
            baseBranch: group.base_ref.replace(/^refs\/heads\//, ""),
            sha: group.head_sha,
            actor: parsed.data.sender.login
        };
    }
    return null;
}

/* GitLab. */

const labPush = z.object({
    ref: z.string().max(300),
    after: z.string().max(64),
    checkout_sha: z.string().nullable().optional(),
    user_username: z.string().max(100).default(""),
    commits,
    total_commits_count: z.number().optional()
});

const labLabels = z.array(z.object({ title: z.string() })).default([]);
const labUser = z.object({ id, username: z.string().max(100) });

const labMerge = z.object({
    user: labUser,
    object_attributes: z.object({
        iid: count,
        action: z.string(),
        oldrev: z.string().optional(),
        draft: z.boolean().optional(),
        work_in_progress: z.boolean().optional(),
        source_project_id: id,
        target_project_id: id,
        source_branch: ref,
        target_branch: ref,
        merge_commit_sha: z.string().nullable().optional(),
        last_commit: z.object({ id: sha })
    }),
    changes: z
        .object({
            draft: z.object({ previous: z.boolean().nullable(), current: z.boolean() }).optional(),
            labels: z.object({ previous: labLabels, current: labLabels }).optional()
        })
        .default({})
});

const labNote = z.object({
    user: labUser,
    object_attributes: z.object({
        id,
        note: text,
        noteable_type: z.string(),
        action: z.string().optional()
    }),
    merge_request: z.object({ iid: count }).optional()
});

function labEvents({ event, payload }: ForgeDelivery): ForgeEvent[] {
    if (event === "Push Hook" || event === "Tag Push Hook") {
        const parsed = labPush.safeParse(payload);
        if (!parsed.success) return [];
        const { ref: full, after, checkout_sha, user_username, total_commits_count } = parsed.data;
        if (ZERO.test(after)) return [];
        // An annotated tag's `after` is the tag object, not the commit.
        const files = filesOf(parsed.data.commits, total_commits_count);
        const found = refPush(full, checkout_sha ?? after, user_username, files);
        return found ? [found] : [];
    }
    if (event === "Merge Request Hook") {
        const parsed = labMerge.safeParse(payload);
        if (!parsed.success) return [];
        const { user, object_attributes: mr, changes } = parsed.data;
        const merged = mr.action === "merge";
        const mergeSha = merged && sha.safeParse(mr.merge_commit_sha).success;
        const pull = (action: PullAction, labels: string[] = []): ForgePull => ({
            kind: "pull",
            action,
            number: mr.iid,
            draft: mr.draft ?? mr.work_in_progress ?? false,
            labels,
            baseBranch: mr.target_branch,
            headBranch: mr.source_branch,
            sha: mergeSha ? (mr.merge_commit_sha as string) : mr.last_commit.id,
            fork: !merged && mr.source_project_id !== mr.target_project_id,
            actor: user.username,
            actorId: user.id
        });
        if (mr.action === "open" || mr.action === "reopen") return [pull("opened")];
        if (merged) return [pull("merged")];
        if (mr.action === "close") return [pull("closed")];
        if (mr.action !== "update") return [];
        // One update can push, leave draft and add a label at once.
        const found: ForgeEvent[] = [];
        if (mr.oldrev) found.push(pull("pushed"));
        if (changes.draft?.previous && !changes.draft.current) found.push(pull("ready"));
        const before = new Set(changes.labels?.previous.map((label) => label.title));
        const added = (changes.labels?.current ?? [])
            .map((label) => label.title)
            .filter((title) => !before.has(title));
        if (added.length > 0) found.push(pull("labeled", added));
        return found;
    }
    if (event === "Note Hook") {
        const parsed = labNote.safeParse(payload);
        if (!parsed.success) return [];
        const { user, object_attributes: note, merge_request: mr } = parsed.data;
        if (note.noteable_type !== "MergeRequest" || !mr || note.action === "update") return [];
        return [
            {
                kind: "comment",
                number: mr.iid,
                commentId: note.id,
                body: note.note,
                actor: user.username,
                actorId: user.id
            }
        ];
    }
    return [];
}

/* Bitbucket Cloud. */

const bitActor = z.object({
    uuid: z.string().max(100),
    display_name: z.string().max(200).default("")
});
const bitNew = z.object({ type: z.string(), name: ref, target: z.object({ hash: sha }) });
const bitPush = z.object({
    actor: bitActor,
    push: z.object({ changes: z.array(z.object({ new: bitNew.nullable() })).max(100) })
});
const bitSide = z.object({
    branch: z.object({ name: ref }),
    commit: z.object({ hash: sha }).nullable(),
    repository: z.object({ full_name: z.string() }).nullable()
});
const bitPull = z.object({
    actor: bitActor,
    pullrequest: z.object({
        id: count,
        draft: z.boolean().default(false),
        source: bitSide,
        destination: bitSide,
        merge_commit: z.object({ hash: sha }).nullable().optional()
    }),
    comment: z.object({ id, content: z.object({ raw: text }) }).optional()
});

const BIT_ACTIONS: Readonly<Record<string, PullAction>> = {
    "pullrequest:created": "opened",
    // Also sent for an edit of the title; the commit is the same then, and one
    // commit starts one run.
    "pullrequest:updated": "pushed",
    "pullrequest:fulfilled": "merged",
    "pullrequest:rejected": "closed"
};

function bitEvents({ event, payload }: ForgeDelivery): ForgeEvent[] {
    if (event === "repo:push") {
        const parsed = bitPush.safeParse(payload);
        if (!parsed.success) return [];
        const { actor, push } = parsed.data;
        return push.changes.flatMap(({ new: next }): ForgeEvent[] =>
            next
                ? [
                      {
                          kind: "push",
                          ref: { type: next.type === "tag" ? "tag" : "branch", name: next.name },
                          sha: next.target.hash,
                          files: null,
                          actor: actor.display_name
                      }
                  ]
                : []
        );
    }
    const parsed = bitPull.safeParse(payload);
    if (!parsed.success) return [];
    const { actor, pullrequest: pull, comment } = parsed.data;
    if (event === "pullrequest:comment_created" && comment) {
        return [
            {
                kind: "comment",
                number: pull.id,
                commentId: comment.id,
                body: comment.content.raw,
                actor: actor.display_name,
                actorId: actor.uuid
            }
        ];
    }
    const action = BIT_ACTIONS[event];
    const commit = action === "merged" ? pull.merge_commit?.hash : pull.source.commit?.hash;
    if (!action || !commit) return [];
    const source = pull.source.repository?.full_name;
    return [
        {
            kind: "pull",
            action,
            number: pull.id,
            draft: pull.draft,
            labels: [],
            baseBranch: pull.destination.branch.name,
            headBranch: pull.source.branch.name,
            sha: commit,
            fork: action !== "merged" && source !== pull.destination.repository?.full_name,
            actor: actor.display_name,
            actorId: actor.uuid
        }
    ];
}

/** The events one delivery amounts to; usually one, often none. */
export function readForgeDelivery(kind: ForgeKind, delivery: ForgeDelivery): ForgeEvent[] {
    if (kind === "gitlab") return labEvents(delivery);
    if (kind === "bitbucket") return bitEvents(delivery);
    const found = hubEvent(delivery);
    return found ? [found] : [];
}
