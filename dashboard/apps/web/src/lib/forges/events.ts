/**
 * From a forge's delivery, or a call to the API, to queued runs.
 *
 * Server-only.
 */

import * as forge from "./api";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { randomUUID } from "node:crypto";
import { accountAuth, unseal } from "./store";
import { kickForgeRuns, publishStatus } from "./executor";
import { deliveryEvent, verifyDelivery } from "./signature";
import type { ForgeAccount, ForgePipeline, Prisma } from "@polaris/db";

/** Waiting runs one pipeline may hold, so a flood of events cannot pile up. */
export const QUEUE_MAX = 50;
/** Finished runs kept per pipeline. */
const HISTORY_MAX = 100;

export type Pipeline = ForgePipeline & { account: ForgeAccount };

export interface RunDraft {
    readonly dedupe: string;
    readonly trigger: core.ForgeTriggerType;
    readonly event: string;
    readonly ref: string;
    readonly fetchRef: string;
    readonly sha: string;
    readonly actor: string;
    readonly payload: Record<string, unknown>;
    readonly secrets: boolean;
}

/** Queue one run. The same dedupe key twice is the same run; returns the new id
 *  or null when nothing was added. */
export async function queueRun(pipeline: Pipeline, draft: RunDraft): Promise<string | null> {
    const waiting = await prisma.forgeRun.count({
        where: { pipelineId: pipeline.id, state: "queued" }
    });
    if (waiting >= QUEUE_MAX) return null;
    const id = randomUUID();
    const made = await prisma.forgeRun.createMany({
        data: [
            {
                id,
                pipelineId: pipeline.id,
                ...draft,
                payload: {
                    ...draft.payload,
                    repository: {
                        full_name: pipeline.repo,
                        default_branch: pipeline.defaultBranch
                    }
                } as Prisma.InputJsonValue
            }
        ],
        skipDuplicates: true
    });
    if (made.count === 0) return null;
    const old = await prisma.forgeRun.findMany({
        where: { pipelineId: pipeline.id, state: { in: ["success", "failed"] } },
        orderBy: { createdAt: "desc" },
        skip: HISTORY_MAX,
        take: 50,
        select: { id: true }
    });
    if (old.length > 0)
        await prisma.forgeRun.deleteMany({ where: { id: { in: old.map((run) => run.id) } } });
    void publishStatus(pipeline, draft.sha, "pending");
    return id;
}

/** The ref under which the repository itself holds a pull request's commits, or
 *  null when the forge keeps none and the source is another repository. */
function pullRef(
    kind: core.ForgeKind,
    number: number,
    headBranch: string,
    fork: boolean
): string | null {
    if (kind === "gitlab") return `refs/merge-requests/${number}/head`;
    if (kind === "bitbucket") return fork ? null : `refs/heads/${headBranch}`;
    return `refs/pull/${number}/head`;
}

function pushDraft(event: core.ForgePush, trigger: core.ForgeTriggerType): RunDraft {
    const full = `refs/${event.ref.type === "tag" ? "tags" : "heads"}/${event.ref.name}`;
    return {
        dedupe: `push:${full}:${event.sha}`,
        trigger,
        event: "push",
        ref: event.ref.name,
        fetchRef: full,
        sha: event.sha,
        actor: event.actor,
        payload: { ref: full, after: event.sha },
        secrets: true
    };
}

async function pullDraft(
    pipeline: Pipeline,
    event: core.ForgePull,
    triggers: readonly core.ForgeTrigger[]
): Promise<RunDraft | null> {
    const auth = accountAuth(pipeline.account);
    const filtersPaths = triggers.some((t) => t.paths.length > 0 || t.ignorePaths.length > 0);
    const files = filtersPaths
        ? await forge.pullFiles(auth, pipeline.repo, event.number).catch(() => null)
        : null;
    const found = core.matchTrigger(triggers, { ...event, files }, pipeline.defaultBranch);
    if (!found) return null;
    // Putting a label on somebody's fork approves it only from someone who
    // could have pushed that code themselves.
    const approved =
        found.type === "pr-label" &&
        event.fork &&
        (await forge.canWrite(auth, pipeline.repo, { id: event.actorId, name: event.actor }));
    const trust = core.forgeTrust({
        fork: event.fork,
        allowForks: pipeline.allowForks,
        approvedByMaintainer: approved
    });
    if (!trust.run) return null;
    const merged = event.action === "merged";
    const fetchRef = merged
        ? `refs/heads/${event.baseBranch}`
        : pullRef(auth.kind, event.number, event.headBranch, event.fork);
    if (!fetchRef) return null;
    const group = { opened: "pull", pushed: "pull", merged: "closed", closed: "closed" };
    const key = group[event.action as keyof typeof group] ?? event.action;
    return {
        dedupe: `${key}:${event.number}:${event.sha}`,
        trigger: found.type,
        event: "pull_request",
        ref: `#${event.number}`,
        fetchRef,
        sha: event.sha,
        actor: event.actor,
        payload: {
            action: merged ? "closed" : event.action === "pushed" ? "synchronize" : event.action,
            number: event.number,
            pull_request: {
                number: event.number,
                draft: event.draft,
                merged,
                base: { ref: event.baseBranch },
                head: { ref: event.headBranch, sha: event.sha }
            }
        },
        secrets: trust.secrets
    };
}

/** A comment runs the pull request only for someone with write access. */
async function commentDraft(
    pipeline: Pipeline,
    event: core.ForgeComment,
    triggers: readonly core.ForgeTrigger[]
): Promise<RunDraft | null> {
    // Matched on the words first, so an ordinary comment costs no call.
    const said = triggers.filter((t) => core.matchTrigger([t], event, pipeline.defaultBranch));
    if (said.length === 0) return null;
    const auth = accountAuth(pipeline.account);
    const actor = { id: event.actorId, name: event.actor };
    if (!(await forge.canWrite(auth, pipeline.repo, actor))) return null;
    const pull = await forge.readPull(auth, pipeline.repo, event.number);
    const found = said.find((t) => core.branchAllowed(t, pull.baseBranch));
    const fetchRef = pullRef(auth.kind, event.number, pull.headBranch, pull.fork);
    if (!found || !fetchRef) return null;
    const trust = core.forgeTrust({
        fork: pull.fork,
        allowForks: pipeline.allowForks,
        approvedByMaintainer: true
    });
    return {
        dedupe: `comment:${event.commentId}`,
        trigger: found.type,
        event: "pull_request",
        ref: `#${event.number}`,
        fetchRef,
        sha: pull.sha,
        actor: event.actor,
        payload: {
            action: "synchronize",
            number: event.number,
            pull_request: {
                number: event.number,
                draft: pull.draft,
                base: { ref: pull.baseBranch },
                head: { ref: pull.headBranch, sha: pull.sha }
            }
        },
        secrets: trust.secrets
    };
}

async function draftFor(
    pipeline: Pipeline,
    event: core.ForgeEvent,
    triggers: readonly core.ForgeTrigger[]
): Promise<RunDraft | null> {
    if (event.kind === "pull") return pullDraft(pipeline, event, triggers);
    if (event.kind === "comment") return commentDraft(pipeline, event, triggers);
    const found = core.matchTrigger(triggers, event, pipeline.defaultBranch);
    if (!found) return null;
    if (event.kind === "push") return pushDraft(event, found.type);
    return {
        dedupe: `queue:${event.sha}`,
        trigger: found.type,
        event: "merge_group",
        ref: event.baseBranch,
        fetchRef: event.ref,
        sha: event.sha,
        actor: event.actor,
        payload: { merge_group: { head_sha: event.sha, base_ref: event.baseBranch } },
        secrets: true
    };
}

/**
 * One webhook delivery for one pipeline. A pipeline that does not exist and a
 * signature that does not match are answered the same way.
 */
export async function receiveDelivery(
    pipelineId: string,
    headers: Headers,
    body: Buffer
): Promise<{ status: number; queued: number }> {
    const pipeline = await prisma.forgePipeline.findUnique({
        where: { id: pipelineId },
        include: { account: true }
    });
    const kind = pipeline?.account.kind as core.ForgeKind;
    if (!pipeline || !verifyDelivery(kind, headers, body, unseal(pipeline.sealedHookKey)))
        return { status: 401, queued: 0 };
    if (!pipeline.enabled) return { status: 200, queued: 0 };
    let payload: unknown;
    try {
        payload = JSON.parse(body.toString("utf8"));
    } catch {
        return { status: 400, queued: 0 };
    }
    const triggers = core.forgeTriggersSchema.parse(pipeline.triggers);
    const events = core.readForgeDelivery(kind, {
        event: deliveryEvent(kind, headers),
        payload
    });
    let queued = 0;
    for (const event of events) {
        const draft = await draftFor(pipeline, event, triggers);
        if (draft && (await queueRun(pipeline, draft))) queued += 1;
    }
    if (queued > 0) void kickForgeRuns();
    return { status: 200, queued };
}

/** A run asked for over the API, on a branch of the repository itself. */
export async function triggerByApi(
    ownerId: string,
    pipelineId: string,
    branch: string | undefined
): Promise<string | null> {
    const pipeline = await prisma.forgePipeline.findFirst({
        where: { id: pipelineId, enabled: true, account: { ownerId } },
        include: { account: true }
    });
    if (!pipeline) return null;
    const triggers = core.forgeTriggersSchema.parse(pipeline.triggers);
    if (!triggers.some((trigger) => trigger.type === "api")) return null;
    const name = branch || pipeline.defaultBranch;
    const sha = await forge.branchSha(accountAuth(pipeline.account), pipeline.repo, name);
    const id = await queueRun(pipeline, {
        dedupe: `api:${randomUUID()}`,
        trigger: "api",
        event: "workflow_dispatch",
        ref: name,
        fetchRef: `refs/heads/${name}`,
        sha,
        actor: "api",
        payload: { ref: `refs/heads/${name}` },
        secrets: true
    });
    if (id) void kickForgeRuns();
    return id;
}
