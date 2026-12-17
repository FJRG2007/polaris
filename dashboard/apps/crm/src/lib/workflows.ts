/**
 * Workflows: saved per kind of record on a shelf, set off by what happens to
 * the records there, and run as whoever saved them last - with what that
 * person's role lets them do on the shelf at the moment it runs, so a workflow
 * never does what its author could not do by hand.
 *
 * What a workflow does is never set off again by itself: a run marks its async
 * context, and the record changes it makes start no other workflow.
 *
 * Server-only.
 */

import { crmT } from "./i18n";
import { prisma, type Prisma } from "@polaris/db";
import { CrmRefusal } from "./errors";
import { host } from "@polaris/app-host";
import type { NewEvent } from "./timeline";
import { listWhere } from "./query";
import { table, writable } from "./columns";
import { loadFields } from "./fields";
import * as records from "./records";
import { importRecords, readRows } from "./import";
import { addLink } from "./links";
import { dueAt } from "../model/links";
import { recordHref } from "../model/related";
import { csvValue } from "../model/csv";
import type { RowProblem } from "../model/import";
import { fieldsOf, primaryField, type CrmObject, type CrmRecord } from "../model/objects";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { actorOn, requireCan, shelfData, shelfWhere, type CrmActor } from "./access";
import * as model from "../model/workflows";

/** A workflow as stored. */
interface StoredWorkflow {
    readonly id: string;
    readonly orgId: string | null;
    readonly userId: string | null;
    readonly object: string;
    readonly name: string;
    readonly trigger: string;
    readonly actions: string;
    readonly enabled: boolean;
    readonly runAsId: string | null;
    readonly runCount: number;
    readonly lastRunAt: Date | null;
    readonly lastError: string | null;
    readonly nextRunAt?: Date | null;
    /** The central automation it moved to: set, this engine starts nothing new for it. */
    readonly movedToId?: string | null;
}

/** What a run knows about why it started. */
export interface RunContext {
    readonly object: CrmObject;
    /** The record it is about, when it is about one. */
    readonly recordId: string | null;
    readonly event: model.RecordEvent | null;
    /** The body of the outside call that set it off. */
    readonly body?: unknown;
}

/** How a webhook's secret is kept: its SHA-256, never the secret. */
export function hookHash(secret: string): string {
    return createHash("sha256").update(secret).digest("hex");
}

/** The longest failure kept on a workflow, in characters. */
const ERROR_MAX = 500;

const running = new AsyncLocalStorage<true>();

/** Run `work` as part of a workflow: the record changes it makes set nothing
 *  else off. */
export function withinWorkflow<T>(work: () => Promise<T>): Promise<T> {
    return running.run(true, work);
}

function toView(row: StoredWorkflow): model.WorkflowView | null {
    const trigger = model.readTrigger(row.trigger);
    if (!trigger) return null;
    return {
        id: row.id,
        name: row.name,
        trigger,
        actions: model.readActions(row.actions),
        enabled: row.enabled,
        runCount: row.runCount,
        lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
        lastError: row.lastError,
        nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null
    };
}

/** The workflows of a kind of record on the reader's shelf. */
export async function listWorkflows(
    actor: CrmActor,
    object: CrmObject
): Promise<model.WorkflowView[]> {
    await requireCan(actor, object, "edit");
    const rows = (await prisma.crmWorkflow.findMany({
        where: { ...shelfWhere(actor.shelf), object },
        orderBy: { createdAt: "asc" },
        take: model.MAX_WORKFLOWS
    })) as StoredWorkflow[];
    return rows.flatMap((row) => toView(row) ?? []);
}

/** Check what the actions name against the shelf, refusing what cannot run:
 *  an action its trigger cannot give it a record for, a field that is not
 *  there, a record made without its name, a kind of record the reader may not
 *  change. */
async function checkActions(
    actor: CrmActor,
    object: CrmObject,
    trigger: model.WorkflowTrigger,
    actions: readonly model.WorkflowAction[]
): Promise<void> {
    const t = await crmT();
    if (trigger.kind === "fieldChanged") {
        const custom = await loadFields(actor.shelf, object);
        if (!fieldsOf(object, custom).some((field) => field.key === trigger.field)) {
            throw new CrmRefusal(t("errors.unknownField"));
        }
    }
    for (const action of actions) {
        if (!model.actionFits(action.kind, trigger.kind)) {
            throw new CrmRefusal(t("workflows.actionNeedsRecord"));
        }
        if (action.kind === "filter" || action.kind === "ifElse" || action.kind === "waitFor") {
            await records.requireListShown(actor, object, { filter: action.when });
        }
        if (action.kind === "ifElse") {
            await checkActions(actor, object, trigger, [...action.then, ...action.otherwise]);
        }
        if (action.kind === "forEach") {
            await requireCan(actor, object, "read");
            await records.requireListShown(actor, object, { filter: action.where });
            // In the loop there is always a record: the one found.
            await checkActions(actor, object, { kind: "manual" }, action.actions);
        }
        if (action.kind === "updateRecord" || action.kind === "createRecord") {
            const target = action.kind === "createRecord" ? action.object : object;
            await requireCan(actor, target, "edit");
            const custom = await loadFields(actor.shelf, target);
            for (const key of Object.keys(action.values)) {
                if (!writable(target, key, custom)) throw new CrmRefusal(t("errors.unknownField"));
            }
            if (action.kind === "createRecord" && !(primaryField(target).key in action.values)) {
                throw new CrmRefusal(t("workflows.createNeedsName"));
            }
        }
        if (action.kind === "createTask") {
            const lists = (await host.crmHost.taskListsFor(who(actor))) ?? [];
            if (!lists.some((list: { id: string }) => list.id === action.listId)) {
                throw new CrmRefusal(t("workflows.noList"));
            }
        }
        if (action.kind === "sendEmail" && !(await host.crmHost.crmCanSendMail(who(actor)))) {
            throw new CrmRefusal(t("workflows.emailNoMailbox"));
        }
        if (action.kind === "sendChat") {
            const channels = (await host.crmHost.crmChatChannels(who(actor))) as { id: string }[];
            if (!channels.some((channel) => channel.id === action.channelId)) {
                throw new CrmRefusal(t("workflows.chatNoChannel"));
            }
        }
        if (action.kind === "notify") {
            const people = new Set((await records.shelfPeople(actor)).map((person) => person.id));
            const custom = await loadFields(actor.shelf, object);
            for (const to of action.to) {
                const ok = to.startsWith(model.FIELD_RECIPIENT)
                    ? fieldsOf(object, custom).some(
                          (field) =>
                              field.kind === "member" &&
                              field.key === to.slice(model.FIELD_RECIPIENT.length)
                      )
                    : people.has(to);
                if (!ok) throw new CrmRefusal(t("workflows.notOnShelf"));
            }
        }
    }
}

/** Make a workflow, or change one on the reader's shelf. It runs as them from
 *  now on. */
export async function saveWorkflow(
    actor: CrmActor,
    object: CrmObject,
    input: model.WorkflowInput
): Promise<model.SavedWorkflow> {
    await requireCan(actor, object, "edit");
    const t = await crmT();
    const parsed = model.workflowInputSchema.safeParse(input);
    if (!parsed.success) throw new CrmRefusal(t("errors.checkInput"));
    const { id, name, trigger, actions, enabled, newHookSecret } = parsed.data;
    await checkActions(actor, object, trigger, actions);
    const data = {
        name,
        nextRunAt: model.nextScheduledRun(trigger, new Date()),
        trigger: JSON.stringify(trigger),
        actions: JSON.stringify(actions),
        enabled,
        runAsId: actor.user.id,
        lastError: null
    };
    const where = { ...shelfWhere(actor.shelf), object };
    // A webhook keeps its address across saves; it gets one when it has none,
    // a new one when asked, and loses it when it stops being a webhook.
    let secret: string | null = null;
    const hook = (had: string | null): { hookHash?: string | null } => {
        if (trigger.kind !== "webhook") return { hookHash: null };
        if (had && !newHookSecret) return {};
        secret = randomBytes(24).toString("base64url");
        return { hookHash: hookHash(secret) };
    };
    const row = await prisma.$transaction(async (tx) => {
        let saved: StoredWorkflow;
        if (id) {
            const found = (await tx.crmWorkflow.findFirst({
                where: { id, ...where }
            })) as (StoredWorkflow & { hookHash?: string | null }) | null;
            if (!found) throw new CrmRefusal(t("errors.notFound"));
            saved = (await tx.crmWorkflow.update({
                where: { id },
                data: { ...data, ...hook(found.hookHash ?? null) }
            })) as StoredWorkflow;
        } else {
            const count = await tx.crmWorkflow.count({ where });
            if (count >= model.MAX_WORKFLOWS) {
                throw new CrmRefusal(t("workflows.tooMany", { max: model.MAX_WORKFLOWS }));
            }
            saved = (await tx.crmWorkflow.create({
                data: { ...shelfData(actor.shelf), object, ...data, ...hook(null) }
            })) as StoredWorkflow;
        }
        await keepVersion(tx, saved.id, data, actor.user.id);
        return saved;
    });
    const made = secret as string | null;
    return made
        ? { workflow: toView(row)!, hookPath: `/api/crm/hooks/${made}` }
        : { workflow: toView(row)! };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Keep what was just saved as the workflow's newest version, unless it is
 *  the newest already, and drop the oldest past `MAX_VERSIONS`. */
async function keepVersion(
    tx: Tx,
    workflowId: string,
    saved: { readonly name: string; readonly trigger: string; readonly actions: string },
    savedById: string
): Promise<void> {
    const newest = await tx.crmWorkflowVersion.findFirst({
        where: { workflowId },
        orderBy: { createdAt: "desc" },
        select: { name: true, trigger: true, actions: true }
    });
    if (
        newest &&
        newest.name === saved.name &&
        newest.trigger === saved.trigger &&
        newest.actions === saved.actions
    ) {
        return;
    }
    await tx.crmWorkflowVersion.create({
        data: {
            workflowId,
            name: saved.name,
            trigger: saved.trigger,
            actions: saved.actions,
            savedById
        }
    });
    const oldest = await tx.crmWorkflowVersion.findFirst({
        where: { workflowId },
        orderBy: { createdAt: "desc" },
        skip: model.MAX_VERSIONS,
        select: { createdAt: true }
    });
    if (oldest) {
        await tx.crmWorkflowVersion.deleteMany({
            where: { workflowId, createdAt: { lte: oldest.createdAt } }
        });
    }
}

/** The saved versions of a workflow on the reader's shelf, newest first. A
 *  version the editor can no longer read is left out. */
export async function listWorkflowVersions(
    actor: CrmActor,
    object: CrmObject,
    id: string
): Promise<model.WorkflowVersionView[]> {
    await requireCan(actor, object, "edit");
    const workflow = await prisma.crmWorkflow.findFirst({
        where: { id, ...shelfWhere(actor.shelf), object },
        select: { id: true }
    });
    if (!workflow) throw new CrmRefusal((await crmT())("errors.notFound"));
    const versions = await prisma.crmWorkflowVersion.findMany({
        where: { workflowId: id },
        orderBy: { createdAt: "desc" },
        take: model.MAX_VERSIONS,
        select: {
            id: true,
            name: true,
            trigger: true,
            actions: true,
            savedById: true,
            createdAt: true
        }
    });
    return versions.flatMap((version) => {
        const trigger = model.readTrigger(version.trigger);
        if (!trigger) return [];
        return [
            {
                id: version.id,
                name: version.name,
                trigger,
                actions: model.readActions(version.actions),
                savedById: version.savedById,
                createdAt: version.createdAt.toISOString()
            }
        ];
    });
}

/** Switch a workflow on or off. */
export async function setWorkflowEnabled(
    actor: CrmActor,
    object: CrmObject,
    id: string,
    enabled: boolean
): Promise<void> {
    await requireCan(actor, object, "edit");
    const row = (await prisma.crmWorkflow.findFirst({
        where: { id, ...shelfWhere(actor.shelf), object }
    })) as StoredWorkflow | null;
    const trigger = row ? model.readTrigger(row.trigger) : null;
    // Switched back on, a schedule picks up from now rather than catching up on
    // every run it missed while off.
    const result = await prisma.crmWorkflow.updateMany({
        where: { id, ...shelfWhere(actor.shelf), object },
        data: {
            enabled,
            ...(enabled && trigger
                ? { nextRunAt: model.nextScheduledRun(trigger, new Date()) }
                : {})
        }
    });
    if (result.count === 0) throw new CrmRefusal((await crmT())("errors.notFound"));
}

/** Delete a workflow. What it already did stays done. */
export async function deleteWorkflow(
    actor: CrmActor,
    object: CrmObject,
    id: string
): Promise<void> {
    await requireCan(actor, object, "edit");
    await prisma.crmWorkflow.deleteMany({ where: { id, ...shelfWhere(actor.shelf), object } });
}

/**
 * Whoever a workflow runs as, on its shelf, with what their role lets them do
 * there now - or null when that person is gone, may no longer use the CRM, or
 * the shelf is somebody else's own.
 */
async function runnerOf(workflow: StoredWorkflow): Promise<CrmActor | null> {
    if (!workflow.runAsId) return null;
    if (!workflow.orgId && workflow.userId !== workflow.runAsId) return null;
    const user = await host.crmHost.crmRunner(workflow.runAsId);
    if (!user) return null;
    return actorOn(user, workflow.orgId, null);
}

/** Somebody, as the hosts that do not need their whole session take them. */
const who = (actor: CrmActor) => ({ id: actor.user.id, isAdmin: actor.user.isAdmin });

/** The task lists and people a workflow's actions may name. */
export async function workflowOptions(actor: CrmActor): Promise<model.WorkflowOptions> {
    const [lists, people, mail, chatChannels] = await Promise.all([
        host.crmHost.taskListsFor(who(actor)),
        records.shelfPeople(actor),
        host.crmHost.crmCanSendMail(who(actor)) as Promise<boolean>,
        host.crmHost.crmChatChannels(who(actor)) as Promise<{ id: string; name: string }[]>
    ]);
    return {
        taskLists: (lists ?? []).map((list: { id: string; name: string; spaceName: string }) => ({
            id: list.id,
            name: list.name,
            spaceName: list.spaceName
        })),
        people: people.map((person) => ({ id: person.id, name: person.name })),
        chatChannels,
        mail
    };
}

/** The record a run is about, read as the runner, or null. */
async function recordOf(runner: CrmActor, context: RunContext): Promise<CrmRecord | null> {
    if (!context.recordId) return null;
    return records.getRecord(runner, context.object, context.recordId).catch(() => null);
}

/** Problems with a value an action wrote, as the sentence a refusal shows. */
async function problemText(
    runner: CrmActor,
    object: CrmObject,
    problems: readonly RowProblem[]
): Promise<string> {
    const t = await crmT();
    const custom = await loadFields(runner.shelf, object).catch(() => []);
    return problems
        .map((problem) => {
            const field = fieldsOf(object, custom).find((one) => one.key === problem.key);
            return t("errors.invalidValue", {
                field:
                    field?.label ?? t(`fields.${object}.${problem.key}` as Parameters<typeof t>[0]),
                reason: t(`invalid.${problem.reason}` as Parameters<typeof t>[0])
            });
        })
        .join(" ");
}

/** An action's values, filled from the record the run is about. */
async function filled(
    runner: CrmActor,
    context: RunContext,
    values: Readonly<Record<string, string>>
): Promise<{ keys: string[]; cells: string[]; record: CrmRecord | null }> {
    const record = await recordOf(runner, context);
    const fields = record
        ? fieldsOf(context.object, await loadFields(runner.shelf, context.object))
        : [];
    const keys = Object.keys(values);
    const cells = keys.map((key) =>
        model.renderTemplate(values[key]!, fields, record?.values ?? {}, context.body)
    );
    return { keys, cells, record };
}

/** Whether the record a run is about matches a filter, read as the runner: a
 *  record they may not see, or none at all, does not. */
async function recordMatches(
    runner: CrmActor,
    context: RunContext,
    filter: model.WorkflowFilter
): Promise<boolean> {
    if (!context.recordId) return false;
    const custom = await loadFields(runner.shelf, context.object);
    await records.requireListShown(runner, context.object, { filter });
    const where = listWhere(context.object, runner, { filter, custom });
    const count = await table(context.object).count({
        where: { AND: [where, { id: context.recordId }] }
    });
    return count > 0;
}

/** Where a run got to: the end, a filter that stopped it, or a delay it now
 *  waits out before the action at `step`. A run waiting for its record to
 *  match waits at that action itself, until `waitUntil` at the latest. */
type Reached =
    | { readonly kind: "done" | "stopped" }
    | {
          readonly kind: "waiting";
          readonly step: number;
          readonly resumeAt: Date;
          readonly waitUntil?: Date;
      };

const DAY_MS = 24 * 60 * 60_000;

/** Actions in turn from `from`, to the end, a filter the record does not pass,
 *  a delay, or a record that does not match yet. `waitUntil` is set when the
 *  run is picked up at a wait for its record: when that wait gives up. */
async function runActions(
    runner: CrmActor,
    workflow: StoredWorkflow,
    list: readonly model.WorkflowAction[],
    context: RunContext,
    from = 0,
    waitUntil: Date | null = null
): Promise<Reached> {
    for (let at = from; at < list.length; at += 1) {
        const action = list[at]!;
        if (action.kind === "delay") {
            return {
                kind: "waiting",
                step: at + 1,
                resumeAt: new Date(Date.now() + action.minutes * 60_000)
            };
        }
        if (action.kind === "waitFor") {
            if (await recordMatches(runner, context, action.when)) continue;
            const until =
                at === from && waitUntil !== null
                    ? waitUntil
                    : new Date(Date.now() + action.days * DAY_MS);
            if (Date.now() < until.getTime()) {
                // Checked again when the record changes, and once more when
                // the wait is up.
                return { kind: "waiting", step: at, resumeAt: until, waitUntil: until };
            }
            if (action.onTimeout === "stop") return { kind: "stopped" };
            continue;
        }
        if ((await runAction(runner, workflow, action, context)) === "stop") {
            return { kind: "stopped" };
        }
    }
    return { kind: "done" };
}

/** One action, done as the runner; "stop" when a filter ends the run. */
async function runAction(
    runner: CrmActor,
    workflow: StoredWorkflow,
    action: model.WorkflowAction,
    context: RunContext
): Promise<void | "stop"> {
    const t = await crmT();
    switch (action.kind) {
        case "filter":
            return (await recordMatches(runner, context, action.when)) ? undefined : "stop";
        case "ifElse": {
            const branch = (await recordMatches(runner, context, action.when))
                ? action.then
                : action.otherwise;
            await runActions(runner, workflow, branch, context);
            return;
        }
        case "forEach": {
            const found = await records.listRecords(runner, context.object, {
                filter: action.where,
                limit: action.limit
            });
            for (const record of found.records) {
                await runActions(runner, workflow, action.actions, {
                    ...context,
                    recordId: record.id,
                    event: null
                });
            }
            return;
        }
        case "updateRecord": {
            if (!context.recordId) throw new CrmRefusal(t("workflows.actionNeedsRecord"));
            const { keys, cells } = await filled(runner, context, action.values);
            const read = await readRows(
                runner,
                context.object,
                { mapping: keys, rows: [cells] },
                false
            );
            const [values] = read.values;
            if (!values) {
                throw new CrmRefusal(
                    await problemText(runner, context.object, read.failed[0]?.problems ?? [])
                );
            }
            await records.updateRecord(runner, context.object, context.recordId, values);
            return;
        }
        case "createRecord": {
            const { keys, cells } = await filled(runner, context, action.values);
            const made = await importRecords(
                runner,
                action.object,
                { mapping: keys, rows: [cells] },
                "created"
            );
            if (made.created === 0) {
                throw new CrmRefusal(
                    await problemText(runner, action.object, made.failed[0]?.problems ?? [])
                );
            }
            return;
        }
        case "httpRequest": {
            const record = await recordOf(runner, context);
            const fields = record
                ? fieldsOf(context.object, await loadFields(runner.shelf, context.object))
                : [];
            const sent = await host.crmHost.crmPostJson(
                action.url,
                JSON.stringify({
                    workflow: { id: workflow.id, name: workflow.name },
                    object: context.object,
                    event: context.event?.kind ?? model.readTrigger(workflow.trigger)?.kind ?? null,
                    record: record
                        ? {
                              id: record.id,
                              fields: Object.fromEntries(
                                  fields.map((field) => [
                                      field.key,
                                      csvValue(field, record.values[field.key])
                                  ])
                              )
                          }
                        : null,
                    body: context.body
                })
            );
            if ("failed" in sent) {
                throw new CrmRefusal(
                    t(
                        sent.failed === "address"
                            ? "workflows.requestRefused"
                            : "workflows.requestUnreachable"
                    )
                );
            }
            if (sent.status < 200 || sent.status >= 300) {
                throw new CrmRefusal(t("workflows.requestFailed", { status: sent.status }));
            }
            return;
        }
        case "createTask": {
            const { cells, record } = await filled(runner, context, { name: action.name });
            const day =
                action.dueInDays === null
                    ? null
                    : new Date(Date.now() + action.dueInDays * 86_400_000)
                          .toISOString()
                          .slice(0, 10);
            const made = await host.crmHost.createTask(who(runner), {
                listId: action.listId,
                name: cells[0]!.trim() || action.name,
                due: dueAt(day)
            });
            if ("refused" in made) throw new CrmRefusal(made.refused || t("activities.tasksOff"));
            if (record && !record.deletedAt) {
                await addLink(runner, context.object, record.id, "task", made.id);
            }
            return;
        }
        case "sendEmail": {
            const { cells } = await filled(runner, context, {
                to: action.to,
                subject: action.subject,
                body: action.body
            });
            const { addresses, invalid } = model.emailRecipients(cells[0]!);
            if (invalid.length > 0) {
                throw new CrmRefusal(t("workflows.emailBadAddress", { address: invalid[0]! }));
            }
            if (addresses.length === 0) throw new CrmRefusal(t("workflows.emailNoAddress"));
            if (addresses.length > model.MAX_EMAIL_RECIPIENTS) {
                throw new CrmRefusal(
                    t("workflows.emailTooMany", { count: model.MAX_EMAIL_RECIPIENTS })
                );
            }
            const sent = (await host.crmHost.crmSendMail(who(runner), {
                to: addresses,
                subject: cells[1]!.trim() || action.subject,
                body: cells[2]!
            })) as { sent: true } | { refused: "mail" };
            if ("refused" in sent) throw new CrmRefusal(t("workflows.emailNoMailbox"));
            return;
        }
        case "sendChat": {
            const { cells } = await filled(runner, context, { body: action.body });
            const body = cells[0]!.trim();
            if (!body) throw new CrmRefusal(t("workflows.chatEmpty"));
            const sent = (await host.crmHost.crmSendChat(who(runner), {
                channelId: action.channelId,
                body
            })) as { sent: true } | { refused: string };
            if ("refused" in sent) throw new CrmRefusal(t("workflows.chatRefused"));
            return;
        }
        case "notify": {
            const { cells, record } = await filled(runner, context, {
                title: action.title,
                body: action.body
            });
            const people = new Set((await records.shelfPeople(runner)).map((person) => person.id));
            const to = new Set<string>();
            for (const one of action.to) {
                if (!one.startsWith(model.FIELD_RECIPIENT)) {
                    to.add(one);
                    continue;
                }
                const named = record?.values[one.slice(model.FIELD_RECIPIENT.length)];
                if (named && typeof named === "object" && "id" in named) to.add(named.id);
            }
            for (const userId of to) {
                if (!people.has(userId)) continue;
                await host.notificationService.createNotification({
                    userId,
                    type: "crm.workflow",
                    title: cells[0]!.trim() || action.title,
                    body: cells[1]!.trim() || null,
                    href: record ? recordHref(context.object, record.id) : null,
                    shelf: runner.shelf.orgId ?? "personal",
                    // The workflow's own words: two identical ones are two messages.
                    dedupKey: null
                });
            }
            return;
        }
    }
}

/** A CRM check as a step of a central automation: whether the run's record matches. */
export function centralMatches(
    runner: CrmActor,
    context: RunContext,
    filter: model.WorkflowFilter
): Promise<boolean> {
    return recordMatches(runner, context, filter);
}

/**
 * A CRM action as a step of a central automation, done as the runner with the
 * same code a workflow's run used. The changes it makes set nothing else off.
 */
export async function centralAction(
    runner: CrmActor,
    automation: { readonly id: string; readonly name: string },
    action: model.WorkflowAction,
    context: RunContext
): Promise<void> {
    const trigger = JSON.stringify({ kind: context.event?.kind ?? "manual" });
    const stand: StoredWorkflow = {
        id: automation.id,
        orgId: runner.shelf.orgId,
        userId: runner.shelf.userId,
        object: context.object,
        name: automation.name,
        trigger,
        actions: "[]",
        enabled: true,
        runAsId: runner.user.id,
        runCount: 0,
        lastRunAt: null,
        lastError: null
    };
    await withinWorkflow(() => runAction(runner, stand, action, context));
}

/** What a failure says on the workflow: a refusal as it was worded, anything
 *  else as a sentence that names nothing internal. */
export async function failureText(caught: unknown): Promise<string> {
    if (caught instanceof CrmRefusal) return caught.message.slice(0, ERROR_MAX);
    console.error("crm: a workflow failed", caught);
    return (await crmT())("errors.generic");
}

/** A run that waited out a delay, picking up where it stopped. */
interface Resume {
    readonly runId: string;
    readonly step: number;
    /** The actions the run started with, stored as text; null on a run from
     *  before they were kept, which goes on with the workflow as saved now. */
    readonly actions: string | null;
    /** A run waiting for its record to match: when that wait gives up. */
    readonly waitUntil?: Date | null;
}

/**
 * Run one workflow to the end, its first failure or a delay, and note how it
 * went - on the run in its log, and on the workflow once the run is over. A
 * run that waits keeps the actions it started with, and is picked up by
 * `resumeWaitingRuns` at the action after the delay - an edit to the workflow
 * meanwhile does not change what a waiting run goes on to do.
 */
export async function runWorkflow(
    workflow: StoredWorkflow,
    context: RunContext,
    resume?: Resume
): Promise<string | null> {
    const runId =
        resume?.runId ??
        (
            await prisma.crmWorkflowRun.create({
                data: {
                    workflowId: workflow.id,
                    status: "running",
                    // The same lease a resumed run holds: a run whose process
                    // dies is failed by `resumeWaitingRuns` once it lapses.
                    resumeAt: new Date(Date.now() + RESUME_LEASE),
                    cause:
                        context.event?.kind ??
                        model.readTrigger(workflow.trigger)?.kind ??
                        "manual",
                    recordId: context.recordId
                },
                select: { id: true }
            })
        ).id;
    const actions = resume?.actions ?? workflow.actions;
    let lastError: string | null = null;
    let reached: Reached = { kind: "done" };
    try {
        const runner = await runnerOf(workflow);
        if (!runner) throw new CrmRefusal((await crmT())("workflows.noRunner"));
        reached = await withinWorkflow(() =>
            runActions(
                runner,
                workflow,
                model.readActions(actions),
                context,
                resume?.step ?? 0,
                resume?.waitUntil ?? null
            )
        );
    } catch (caught) {
        lastError = await failureText(caught);
    }
    const now = new Date();
    if (lastError === null && reached.kind === "waiting") {
        await prisma.crmWorkflowRun.updateMany({
            where: { id: runId, status: "running" },
            data: {
                status: "waiting",
                step: reached.step,
                resumeAt: reached.resumeAt,
                waitUntil: reached.waitUntil ?? null,
                body: context.body === undefined ? null : JSON.stringify(context.body),
                actions
            }
        });
        return null;
    }
    const ended = await prisma.crmWorkflowRun.updateMany({
        where: { id: runId, status: "running" },
        data: {
            status: lastError !== null ? "failed" : reached.kind,
            error: lastError,
            finishedAt: now,
            resumeAt: null,
            waitUntil: null,
            body: null,
            actions: null
        }
    });
    if (ended.count === 0) return lastError;
    await prisma.crmWorkflow.update({
        where: { id: workflow.id },
        data: { runCount: { increment: 1 }, lastRunAt: now, lastError }
    });
    await pruneRuns(workflow.id);
    return lastError;
}

/** Keep the latest runs of a workflow, and every run still waiting. */
async function pruneRuns(workflowId: string): Promise<void> {
    const oldest = await prisma.crmWorkflowRun.findFirst({
        where: { workflowId },
        orderBy: { startedAt: "desc" },
        skip: model.MAX_RUNS,
        select: { startedAt: true }
    });
    if (!oldest) return;
    await prisma.crmWorkflowRun.deleteMany({
        where: { workflowId, startedAt: { lte: oldest.startedAt }, status: { not: "waiting" } }
    });
}

/** The latest runs of a workflow on the reader's shelf, newest first. */
export async function listWorkflowRuns(
    actor: CrmActor,
    object: CrmObject,
    id: string
): Promise<model.WorkflowRunView[]> {
    await requireCan(actor, object, "edit");
    const workflow = await prisma.crmWorkflow.findFirst({
        where: { id, ...shelfWhere(actor.shelf), object },
        select: { id: true }
    });
    if (!workflow) throw new CrmRefusal((await crmT())("errors.notFound"));
    const runs = await prisma.crmWorkflowRun.findMany({
        where: { workflowId: id },
        orderBy: { startedAt: "desc" },
        take: RUNS_SHOWN,
        select: {
            id: true,
            status: true,
            cause: true,
            recordId: true,
            error: true,
            startedAt: true,
            finishedAt: true,
            resumeAt: true
        }
    });
    return runs.map((run) => ({
        id: run.id,
        status: (model.RUN_STATUSES as readonly string[]).includes(run.status)
            ? (run.status as model.RunStatus)
            : "failed",
        cause: run.cause,
        recordId: run.recordId,
        error: run.error,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
        resumeAt: run.resumeAt?.toISOString() ?? null
    }));
}

/** The most runs the log shows. */
const RUNS_SHOWN = 50;

/** A waiting run's stored call body, or nothing. */
function storedBody(text: string | null): unknown {
    if (text === null) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** How long a run may go on before it is taken for cut short. */
const RESUME_LEASE = 30 * 60_000;

/**
 * Pick up the runs whose delay is over, once each: a run is claimed by moving
 * it out of waiting, for a lease, before it goes on. A run of a workflow
 * switched off since is canceled instead. A run still running once its lease
 * is up was cut short - its process stopped - and is failed rather than run
 * again, since the steps it already took would be repeated. Returns how many
 * went on.
 */
export async function resumeWaitingRuns(now: Date = new Date()): Promise<number> {
    const due = await prisma.crmWorkflowRun.findMany({
        where: {
            OR: [
                { status: { in: ["waiting", "running"] }, resumeAt: { lte: now } },
                {
                    status: "running",
                    resumeAt: null,
                    startedAt: { lte: new Date(now.getTime() - RESUME_LEASE) }
                }
            ]
        },
        orderBy: { resumeAt: "asc" },
        take: SCHEDULE_BATCH,
        include: { workflow: true }
    });
    let ran = 0;
    for (const run of due) {
        if (run.status === "running") {
            await failCutShort(run.id, run.workflow.id, run.resumeAt, now);
            continue;
        }
        if (await resumeRun(run, now)) ran += 1;
    }
    return ran;
}

type WaitingRun = Prisma.CrmWorkflowRunGetPayload<{ include: { workflow: true } }>;

/**
 * Go on with one waiting run, claimed first by moving it out of waiting for a
 * lease so it goes on once. A run of a workflow switched off since is
 * canceled instead. Returns whether it went on.
 */
async function resumeRun(run: WaitingRun, now: Date): Promise<boolean> {
    const claimed = await prisma.crmWorkflowRun.updateMany({
        where: { id: run.id, status: run.status, resumeAt: run.resumeAt },
        data: { status: "running", resumeAt: new Date(now.getTime() + RESUME_LEASE) }
    });
    if (claimed.count === 0) return false;
    if (!run.workflow.enabled) {
        await prisma.crmWorkflowRun.update({
            where: { id: run.id },
            data: {
                status: "cancelled",
                finishedAt: now,
                resumeAt: null,
                waitUntil: null,
                body: null,
                actions: null
            }
        });
        return false;
    }
    await runWorkflow(
        run.workflow,
        {
            object: run.workflow.object as CrmObject,
            recordId: run.recordId,
            event: null,
            body: storedBody(run.body)
        },
        { runId: run.id, step: run.step, actions: run.actions, waitUntil: run.waitUntil }
    );
    return true;
}

/**
 * The runs of these workflows waiting for one of these records to match, gone
 * on with now that it changed: each checks the record again and goes on, or
 * waits on until its wait is up.
 */
async function wakeWaitingRuns(
    workflows: readonly StoredWorkflow[],
    recordIds: readonly string[]
): Promise<void> {
    const runs = await prisma.crmWorkflowRun.findMany({
        where: {
            workflowId: { in: workflows.map((one) => one.id) },
            recordId: { in: [...new Set(recordIds)] },
            status: "waiting",
            waitUntil: { not: null }
        },
        orderBy: { resumeAt: "asc" },
        take: SCHEDULE_BATCH,
        include: { workflow: true }
    });
    const now = new Date();
    for (const run of runs) await resumeRun(run, now);
}

/** End a run whose lease lapsed as failed, and note it on its workflow. */
async function failCutShort(
    runId: string,
    workflowId: string,
    lease: Date | null,
    now: Date
): Promise<void> {
    const error = (await crmT())("workflows.cutShort");
    const claimed = await prisma.crmWorkflowRun.updateMany({
        where: { id: runId, status: "running", resumeAt: lease },
        data: {
            status: "failed",
            error,
            finishedAt: now,
            resumeAt: null,
            body: null,
            actions: null
        }
    });
    if (claimed.count === 0) return;
    await prisma.crmWorkflow.update({
        where: { id: workflowId },
        data: { runCount: { increment: 1 }, lastRunAt: now, lastError: error }
    });
}

/** The workflows a kind of record can be run through by hand, for its page. */
export async function listManualWorkflows(
    actor: CrmActor,
    object: CrmObject
): Promise<{ id: string; name: string }[]> {
    await requireCan(actor, object, "edit");
    const rows = (await prisma.crmWorkflow.findMany({
        where: { ...shelfWhere(actor.shelf), object, enabled: true },
        orderBy: { name: "asc" },
        take: model.MAX_WORKFLOWS
    })) as StoredWorkflow[];
    const own = rows
        .filter((row) => !row.movedToId && model.readTrigger(row.trigger)?.kind === "manual")
        .map((row) => ({ id: row.id, name: row.name }));
    const central = await (await import("./automation-central")).manualAutomations(actor, object);
    return [...own, ...central].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Run a manual workflow on a record, for somebody who may change that record.
 * It runs as whoever saved it, like any other run; the answer says whether it
 * failed and why.
 */
export async function runManualWorkflow(
    actor: CrmActor,
    object: CrmObject,
    recordId: string,
    workflowId: string
): Promise<{ error: string | null }> {
    await requireCan(actor, object, "edit");
    const t = await crmT();
    const row = (await prisma.crmWorkflow.findFirst({
        where: { id: workflowId, ...shelfWhere(actor.shelf), object, enabled: true }
    })) as StoredWorkflow | null;
    const record = await records.getRecord(actor, object, recordId);
    if (!record || record.deletedAt) throw new CrmRefusal(t("errors.notFound"));
    if (!row || row.movedToId || model.readTrigger(row.trigger)?.kind !== "manual") {
        // An automation's id: it runs there, and its run says how it went.
        const started = await (
            await import("./automation-central")
        ).runManualAutomation(actor, object, recordId, workflowId);
        if (started === null) throw new CrmRefusal(t("workflows.gone"));
        return { error: started ? null : t("workflows.notStarted") };
    }
    return { error: await runWorkflow(row, { object, recordId, event: null }) };
}

/**
 * What the timeline just logged, handed to the workflows it sets off. Called
 * for every logged change; reads nothing when the change can set nothing off.
 * A change a workflow's run makes sets no workflow off, so runs cannot set
 * each other off in a loop, but it still wakes the runs waiting for the
 * record: each of those goes on only when it matches, and is claimed first.
 */
export async function onRecordEvents(
    actor: CrmActor,
    object: CrmObject,
    logged: readonly NewEvent[]
): Promise<void> {
    const inRun = running.getStore() === true;
    const events = model.eventsOf(logged);
    if (events.length === 0) return;
    const rows = (await prisma.crmWorkflow.findMany({
        where: { ...shelfWhere(actor.shelf), object, enabled: true },
        take: model.MAX_WORKFLOWS
    })) as StoredWorkflow[];
    await (
        await import("./automation-central")
    )
        .fireRecordEvents(actor, object, events, inRun)
        .catch((caught: unknown) => console.error("crm: automations were not set off", caught));
    if (rows.length === 0) return;
    if (!inRun) {
        const fields = fieldsOf(object, await loadFields(actor.shelf, object));
        // A workflow that moved runs as its automation, set off from there.
        for (const row of rows.filter((one) => !one.movedToId)) {
            const trigger = model.readTrigger(row.trigger);
            if (!trigger) continue;
            for (const event of events) {
                if (!model.triggerMatches(trigger, event, fields)) continue;
                await runWorkflow(row, { object, recordId: event.recordId, event });
            }
        }
    }
    await wakeWaitingRuns(
        rows,
        events.map((event) => event.recordId)
    );
}

/** The most scheduled runs one pass starts. The rest wait a minute. */
const SCHEDULE_BATCH = 50;

/**
 * Run the scheduled workflows that are due, once each. A run is claimed by
 * moving its next run on before it starts, so two passes never both start it;
 * a missed run is not caught up on - the next is counted from now. Returns how
 * many ran.
 */
export async function runDueSchedules(now: Date = new Date()): Promise<number> {
    const rows = (await prisma.crmWorkflow.findMany({
        where: { enabled: true, movedToId: null, nextRunAt: { lte: now } },
        orderBy: { nextRunAt: "asc" },
        take: SCHEDULE_BATCH
    })) as (StoredWorkflow & { nextRunAt: Date })[];
    let ran = 0;
    for (const row of rows) {
        const trigger = model.readTrigger(row.trigger);
        const next = trigger ? model.nextScheduledRun(trigger, now) : null;
        const claimed = await prisma.crmWorkflow.updateMany({
            where: { id: row.id, nextRunAt: row.nextRunAt },
            data: { nextRunAt: next }
        });
        if (claimed.count === 0 || trigger?.kind !== "schedule") continue;
        await runWorkflow(row, { object: row.object as CrmObject, recordId: null, event: null });
        ran += 1;
    }
    const central = await (
        await import("./automation-central")
    )
        .fireDueSchedules(now)
        .catch((caught: unknown) => {
            console.error("crm: scheduled automations were not set off", caught);
            return 0;
        });
    return ran + central + (await resumeWaitingRuns(now));
}

/** What an outside call to a webhook address came to. */
export type HookAnswer = "unknown" | "badBody" | { readonly error: string | null };

/**
 * An outside call to a webhook address: the enabled webhook workflow its
 * secret names, run with the call's body read as JSON (an empty body is
 * nothing). Nothing about the workflow - not even whether its body would have
 * read - is told to a caller whose address names none.
 */
export async function runHook(secret: string, text: string): Promise<HookAnswer> {
    const row = (await prisma.crmWorkflow.findFirst({
        where: { hookHash: hookHash(secret), enabled: true }
    })) as StoredWorkflow | null;
    if (!row || model.readTrigger(row.trigger)?.kind !== "webhook") return "unknown";
    let body: unknown = null;
    if (text.trim() !== "") {
        try {
            body = JSON.parse(text);
        } catch {
            return "badBody";
        }
    }
    if (row.movedToId) {
        const started = await (
            await import("./automation-central")
        ).fireHook(row.movedToId, row.object as CrmObject, body);
        return started ? { error: null } : "unknown";
    }
    return {
        error: await runWorkflow(row, {
            object: row.object as CrmObject,
            recordId: null,
            event: null,
            body
        })
    };
}
