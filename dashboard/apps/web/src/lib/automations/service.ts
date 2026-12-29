/**
 * Automations as the screens see them: listing a shelf, editing a draft,
 * publishing, switching on and off, running by hand, and the runs list.
 *
 * Every write checks `mayEditShelf`, the same check the screens use to hide
 * what they would refuse, and every read is bounded.
 */

import type { AppStepView } from "./app-steps";
import type { AppEventView } from "./app-events";
import type { AppSlot } from "@/lib/app-extensions/types";
import { prisma } from "@polaris/db";
import { cancelRun, loadGraph, loadGraphs } from "./engine";
import * as core from "@polaris/core";
import type { RunActor } from "./types";
import { isUuid } from "@/lib/uuid";
import { randomUUID } from "node:crypto";
import { recordAudit } from "@/lib/audit-service";
import { emitAutomationEvent, kickIntake } from "./outbox";
import { armVersion, disarm, hookPath, manualSubject } from "./triggers";
import { callCycle } from "./calls";
import { automationIssues } from "./node-registry";
import { appAutomationWarnings } from "@/lib/app-extensions/registry";
import { mayAllowLocalNetwork, mayEditShelf, mayReadShelf, type Shelf, type ShelfAction } from "./runner";
import { AutomationAccessError } from "./access-error";
import { madeBy, switchedOnBy } from "./quota";
import { withRoom, type LimitDb } from "@/lib/limits/room";
import { clearAutomationAccess, grantedAutomationIds } from "./access";
import { checkChatWebhooks } from "./chat-webhooks";
import { checkNoticeTargets } from "./notice-targets";
import { dropGrantsFor, grantedSubjects } from "@/lib/access/grants";
import { AGENT_RULE_PREFIX } from "@/lib/agents/rule-prefix";

export { AutomationAccessError };

const L = core.AUTOMATION_LIMITS;
const OTHERS_LISTED = 1000;

export function shelfWhere(shelf: Shelf) {
    return shelf.orgId ? { orgId: shelf.orgId } : { userId: shelf.userId, orgId: null };
}

export interface AutomationRow {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly enabled: boolean;
    readonly published: boolean;
    readonly mode: string;
    readonly lastRunAt: string | null;
    readonly lastStatus: string | null;
    readonly updatedAt: string;
    readonly folderId: string | null;
    readonly tags: readonly string[];
    /** Whether Run now would start it: switched on, published, with a Run by
     *  hand trigger in what is published. Absent on a list cached before. */
    readonly runnable?: boolean;
    /** Somebody else's automation, shared with this reader to look at. */
    readonly shared?: boolean;
    /** The app that made it and the thing of that app it acts on; absent on a list cached before. */
    readonly origin?: string | null;
    readonly originRef?: string | null;
}

/** The app an automation came from, and the thing of that app it belongs to - a place. */
export interface OriginFilter {
    readonly origin: string;
    readonly originRef?: string | null;
}

export async function listAutomations(
    actor: RunActor,
    shelf: Shelf,
    from?: OriginFilter
): Promise<{ rows: AutomationRow[]; canEdit: boolean }> {
    // An account holding the permission for some automations only: those, on its own shelf.
    const granted = actor.scoped ? await grantedAutomationIds(actor) : null;
    if (!granted && !(await mayReadShelf(actor, shelf))) return { rows: [], canEdit: false };
    // Automations shared with this reader are listed on their personal shelf.
    const lent =
        !granted && !shelf.orgId && !from
            ? [...(await grantedSubjects(actor.id, "automation.automation")).keys()]
            : [];
    const rows = await prisma.automation.findMany({
        where: {
            ...(granted
                ? { id: { in: granted }, userId: actor.id, orgId: null }
                : lent.length
                  ? { OR: [shelfWhere(shelf), { id: { in: lent } }] }
                  : shelfWhere(shelf)),
            ...(from
                ? { origin: from.origin, ...(from.originRef ? { originRef: from.originRef } : {}) }
                : {}),
            // Repository rules are listed per repository, in Polar's code review.
            // (A bare NOT would also drop every row with no legacyRef.)
            AND: [
                {
                    OR: [
                        { legacyRef: null },
                        { NOT: { legacyRef: { startsWith: AGENT_RULE_PREFIX } } }
                    ]
                }
            ]
        },
        orderBy: { updatedAt: "desc" },
        take: L.perShelf,
        select: {
            id: true,
            name: true,
            description: true,
            enabled: true,
            publishedVersionId: true,
            mode: true,
            lastRunAt: true,
            lastStatus: true,
            updatedAt: true,
            folderId: true,
            tags: true,
            orgId: true,
            userId: true,
            origin: true,
            originRef: true
        }
    });
    const own = (row: { orgId: string | null; userId: string | null }) =>
        shelf.orgId ? row.orgId === shelf.orgId : !row.orgId && row.userId === shelf.userId;
    const live = rows.flatMap((row) =>
        row.enabled && row.publishedVersionId ? [row.publishedVersionId] : []
    );
    const manual = live.length
        ? await prisma.automationTrigger.findMany({
              where: {
                  automationId: { in: rows.map((row) => row.id) },
                  versionId: { in: live },
                  eventType: "core.manual"
              },
              select: { versionId: true }
          })
        : [];
    const runnable = new Set(manual.map((trigger) => trigger.versionId));
    return {
        canEdit: granted ? false : await mayEditShelf(actor, shelf),
        rows: rows.map((row) => ({
            id: row.id,
            name: row.name,
            description: row.description,
            enabled: row.enabled,
            published: row.publishedVersionId !== null,
            mode: row.mode,
            lastRunAt: row.lastRunAt?.toISOString() ?? null,
            lastStatus: row.lastStatus,
            updatedAt: row.updatedAt.toISOString(),
            // A shared one is not filed in this reader's folders.
            folderId: own(row) ? row.folderId : null,
            tags: row.tags ?? [],
            origin: row.origin ?? null,
            originRef: row.originRef ?? null,
            ...(own(row) ? {} : { shared: true }),
            runnable:
                row.enabled &&
                row.publishedVersionId !== null &&
                runnable.has(row.publishedVersionId)
        }))
    };
}

/** `write` is what is about to be done: true edits. */
export async function load(actor: RunActor, id: string, write: boolean | ShelfAction) {
    const row = await prisma.automation.findUnique({
        where: { id },
        select: {
            id: true,
            orgId: true,
            userId: true,
            name: true,
            description: true,
            enabled: true,
            createdById: true,
            draft: true,
            publishedVersionId: true,
            mode: true,
            maxRuns: true,
            rateLimit: true,
            allowLocalNetwork: true,
            sceneIcon: true,
            sceneColor: true,
            runAsId: true,
            origin: true,
            originRef: true,
            updatedAt: true
        }
    });
    if (!row) throw new AutomationAccessError("notFound");
    if (!(await mayReadShelf(actor, row))) {
        // Shared with this reader: looked at, never changed.
        const held = await grantedSubjects(actor.id, "automation.automation");
        if (!held.has(row.id)) throw new AutomationAccessError("notFound");
        if (write) throw new AutomationAccessError("forbidden");
        return row;
    }
    if (write && !(await mayEditShelf(actor, row, write === true ? "edit" : write)))
        throw new AutomationAccessError("forbidden");
    return row;
}

export interface AutomationDetail {
    /** Where installed apps draw their nodes' settings, by app id; filled in by the screen's action. */
    readonly appNodes?: Readonly<Record<string, AppSlot>>;
    /** Node types a scene can switch off again; filled in by the screen's action. */
    readonly sceneSteps?: readonly string[];
    /** The apps whose events this viewer may start automations on; filled in by the screen's action. */
    readonly eventApps?: readonly core.AppEventApp[];
    /** The steps installed apps declare in their manifests, this account may add. */
    readonly appSteps?: readonly AppStepView[];
    /** The events installed apps declare in their manifests, this account may start automations on. */
    readonly appEvents?: readonly AppEventView[];
    /** Still under the name it was created with, in any language; filled in by the screen's action. */
    readonly unnamed?: boolean;
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly enabled: boolean;
    readonly published: boolean;
    readonly mode: core.AutomationMode;
    readonly maxRuns: number;
    readonly rateLimit: number;
    readonly allowLocalNetwork: boolean;
    /** The icon it is offered with as a scene in Places; null when it is not one. */
    readonly sceneIcon: string | null;
    readonly sceneColor: string | null;
    readonly canEdit: boolean;
    /** Null when this reader may change the local network switch, else why not. */
    readonly localNetworkRefusal: "orgAdminOnly" | "instanceAdminOnly" | null;
    readonly draft: core.AutomationGraph;
    /** The path of each webhook trigger's address, by node id. Shown only to editors. */
    readonly hooks: Readonly<Record<string, string>>;
    readonly isOrg: boolean;
    /** The app that made it and the thing of that app it belongs to, such as a
     *  place; null for one made here. Its list is filtered to them. */
    readonly origin: string | null;
    readonly originRef: string | null;
    /** The live version, to tell the draft from it. */
    readonly publishedVersion: {
        readonly id: string;
        readonly number: number;
        readonly graph: core.AutomationGraph;
    } | null;
    /** The newest test run of the draft, whose outputs the canvas shows on each node. */
    readonly lastTestRunId: string | null;
    /** The other automations on the same shelf: what Run another automation and An automation failed can name. */
    readonly others: readonly { readonly id: string; readonly name: string }[];
}

export async function getAutomation(actor: RunActor, id: string): Promise<AutomationDetail> {
    const row = await load(actor, id, false);
    const canEdit = await mayEditShelf(actor, row);
    const parsed = core.automationGraphSchema.safeParse(row.draft);
    const graph = parsed.success ? parsed.data : core.emptyGraph();
    const draft = canEdit ? graph : core.withoutPins(graph);
    const hooks: Record<string, string> = {};
    if (canEdit)
        for (const node of draft.nodes)
            if (node.type === "core.webhook") {
                const config = core.CORE_NODE_CONFIGS["core.webhook"].safeParse(node.config);
                hooks[node.id] = hookPath(
                    row.id,
                    node.id,
                    config.success ? config.data.rotation : 0
                );
            }
    const lanAllowed = await mayAllowLocalNetwork(actor, row);
    const named = namedAutomations(draft).filter((other) => other !== row.id);
    const shelf = row.orgId ? { orgId: row.orgId } : { orgId: null, userId: row.userId };
    // Somebody it was shared with sees the names its own steps use, not the shelf's list.
    const onShelf = await mayReadShelf(actor, row);
    const [live, lastTest, listed, kept] = await Promise.all([
        row.publishedVersionId
            ? prisma.automationVersion.findUnique({
                  where: { id: row.publishedVersionId },
                  select: { id: true, number: true, graph: true }
              })
            : null,
        canEdit
            ? prisma.automationRun.findFirst({
                  where: { automationId: row.id, test: true },
                  orderBy: { queuedAt: "desc" },
                  select: { id: true }
              })
            : null,
        prisma.automation.findMany({
            where: onShelf ? { ...shelf, id: { not: row.id } } : { id: { in: [] } },
            orderBy: { name: "asc" },
            take: OTHERS_LISTED,
            select: { id: true, name: true }
        }),
        named.length
            ? prisma.automation.findMany({
                  where: { ...shelf, id: { in: named } },
                  select: { id: true, name: true }
              })
            : []
    ]);
    const others = [
        ...listed,
        ...kept.filter((one) => !listed.some((other) => other.id === one.id))
    ].sort((a, b) => a.name.localeCompare(b.name));
    const liveGraph = live ? core.automationGraphSchema.safeParse(live.graph) : null;
    return {
        id: row.id,
        name: row.name,
        description: row.description,
        enabled: row.enabled,
        published: row.publishedVersionId !== null,
        mode: (core.AUTOMATION_MODES as readonly string[]).includes(row.mode)
            ? (row.mode as core.AutomationMode)
            : "single",
        maxRuns: row.maxRuns,
        rateLimit: row.rateLimit,
        allowLocalNetwork: row.allowLocalNetwork,
        sceneIcon: row.sceneIcon,
        sceneColor: row.sceneColor,
        canEdit,
        localNetworkRefusal: lanAllowed ? null : row.orgId ? "orgAdminOnly" : "instanceAdminOnly",
        draft,
        hooks,
        isOrg: row.orgId !== null,
        origin: row.origin ?? null,
        originRef: row.originRef ?? null,
        publishedVersion:
            live && liveGraph?.success
                ? { id: live.id, number: live.number, graph: liveGraph.data }
                : null,
        lastTestRunId: lastTest?.id ?? null,
        others
    };
}

/** The other automations a graph's Run another automation and An automation failed steps name. */
function namedAutomations(graph: core.AutomationGraph): string[] {
    const ids = new Set<string>();
    for (const node of graph.nodes) {
        const config = (node.config ?? {}) as { automationId?: unknown; automations?: unknown };
        if (node.type === "core.run" && typeof config.automationId === "string")
            ids.add(config.automationId);
        if (node.type === "core.failed" && Array.isArray(config.automations))
            for (const id of config.automations) if (typeof id === "string") ids.add(id);
    }
    return [...ids].filter(isUuid);
}

export async function shelfOf(id: string): Promise<Shelf> {
    const row = await prisma.automation.findUnique({
        where: { id },
        select: { orgId: true, userId: true }
    });
    if (!row) throw new AutomationAccessError("notFound");
    return row;
}

export async function createAutomation(
    actor: RunActor,
    input: {
        name: string;
        description: string;
        orgId: string | null;
        template?: core.AutomationTemplate;
    },
    timeZone: string,
    templateWords?: core.TemplateWords
): Promise<string> {
    const shelf: Shelf = { orgId: input.orgId, userId: input.orgId ? null : actor.id };
    if (!(await mayEditShelf(actor, shelf))) throw new AutomationAccessError("forbidden");
    if ((await prisma.automation.count({ where: shelfWhere(shelf) })) >= L.perShelf)
        throw new AutomationAccessError("limit");
    const graph =
        input.template && templateWords
            ? core.templateGraph(input.template, timeZone, templateWords)
            : core.emptyGraph(timeZone);
    if (graph.nodes.length === 0)
        graph.nodes.push({
            id: core.automationNodeId(),
            type: "core.manual",
            typeVersion: 1,
            config: {}
        });
    const row = await withRoom(actor.id, [madeBy(actor.id)], (db) => db.automation.create({
        data: {
            orgId: shelf.orgId,
            userId: shelf.userId,
            createdById: actor.id,
            name: input.name,
            description: input.description,
            draft: graph as object,
            mode: core.DEFAULT_AUTOMATION_MODE,
            maxRuns: core.DEFAULT_MAX_RUNS,
            rateLimit: core.DEFAULT_RATE_LIMIT
        },
        select: { id: true }
    }));
    return row.id;
}

/**
 * The address a webhook trigger answers on, for one the editor holds that is
 * not saved yet or was given a new address since: the screen shows it from the
 * moment the trigger is added rather than after a save. Derived as on publish;
 * it starts working once a version with that node and rotation is published.
 */
export async function hookAddress(
    actor: RunActor,
    automationId: string,
    nodeId: string,
    rotation: number
): Promise<string> {
    const row = await load(actor, automationId, true);
    return hookPath(row.id, nodeId, rotation);
}

/** Secrets the graph names must be the automation's own shelf's. */
export async function checkSecrets(shelf: Shelf, graph: core.AutomationGraph): Promise<void> {
    const ids = new Set<string>();
    const collect = (value: unknown, key?: string) => {
        if (typeof value === "string" && (key === "secretId" || key === "urlSecretId"))
            ids.add(value);
        else if (value && typeof value === "object")
            for (const [k, v] of Object.entries(value)) collect(v, k);
    };
    for (const node of graph.nodes) collect(node.config);
    if (ids.size === 0) return;
    const found = await prisma.automationSecret.count({
        where: { id: { in: [...ids] }, ...shelfWhere(shelf) }
    });
    if (found !== ids.size) throw new AutomationAccessError("secretMissing");
}

export async function saveDraft(
    actor: RunActor,
    id: string,
    graph: core.AutomationGraph
): Promise<core.AutomationIssue[]> {
    const row = await load(actor, id, true);
    // A step still being filled in may be saved; everything else wrong is refused.
    const problems = core.blockingIssues(await automationIssues(graph, { automationId: id }));
    if (problems.some((problem) => problem.code !== "badConfig")) return problems;
    const cycle = await callCycle(id, graph, publishedGraphOf);
    if (cycle) return [{ severity: "error", code: "callCycle", node: cycle.node }];
    await checkSecrets(row, graph);
    await checkChatWebhooks(actor, graph, row.draft);
    await checkNoticeTargets(actor, graph, row.draft);
    await prisma.automation.update({
        where: { id },
        data: { draft: graph as object, draftUpdatedAt: new Date() }
    });
    return problems;
}

/**
 * What the app that made an automation warns about in this draft, beside the
 * live automations it made for the same thing (the same place, say). Words for
 * the editor, never a reason to refuse a save; an automation made here has none.
 */
export async function appWarnings(
    actor: RunActor,
    id: string,
    graph: core.AutomationGraph
): Promise<{ node?: string; text: string }[]> {
    const row = await load(actor, id, false);
    if (!row.origin || !row.originRef) return [];
    const siblings = await prisma.automation.findMany({
        where: {
            ...shelfWhere(row),
            origin: row.origin,
            originRef: row.originRef,
            id: { not: id },
            enabled: true,
            publishedVersionId: { not: null }
        },
        take: L.perShelf,
        select: { id: true, name: true, publishedVersionId: true }
    });
    const graphs = await loadGraphs(
        siblings.flatMap((other) => (other.publishedVersionId ? [other.publishedVersionId] : []))
    );
    const others = siblings.flatMap((other) => {
        const published = other.publishedVersionId
            ? graphs.get(other.publishedVersionId)
            : undefined;
        return published ? [{ id: other.id, name: other.name, graph: published }] : [];
    });
    return appAutomationWarnings(row.origin, {
        actorId: actor.id,
        automationId: id,
        name: row.name,
        graph,
        others
    });
}

/** Make the draft live: a new immutable version, armed, running as whoever published it. */
/** The live graph of another automation, for following a chain of calls. */
async function publishedGraphOf(target: string): Promise<core.AutomationGraph | null> {
    const other = await prisma.automation.findUnique({
        where: { id: target },
        select: { publishedVersionId: true }
    });
    return other?.publishedVersionId ? loadGraph(other.publishedVersionId) : null;
}

export async function publishAutomation(
    actor: RunActor,
    id: string
): Promise<core.AutomationIssue[]> {
    const row = await load(actor, id, true);
    const parsed = core.automationGraphSchema.safeParse(row.draft);
    if (!parsed.success) throw new AutomationAccessError("invalid");
    const problems = core.blockingIssues(
        await automationIssues(parsed.data, { automationId: id, forPublish: true })
    );
    if (problems.length > 0) return problems;
    const cycle = await callCycle(id, parsed.data, publishedGraphOf);
    if (cycle) return [{ severity: "error", code: "callCycle", node: cycle.node }];
    await checkSecrets(row, parsed.data);
    await checkChatWebhooks(actor, parsed.data);
    await checkNoticeTargets(actor, parsed.data);
    const last = await prisma.automationVersion.findFirst({
        where: { automationId: id },
        orderBy: { number: "desc" },
        select: { number: true }
    });
    const version = await prisma.automationVersion.create({
        // Pinned samples belong to test runs of the draft, never to a live version.
        data: {
            automationId: id,
            number: Math.max(0, last?.number ?? 0) + 1,
            graph: core.withoutPins(parsed.data) as object,
            savedById: actor.id
        },
        select: { id: true }
    });
    const publish = (db: LimitDb) =>
        db.automation.update({
            where: { id },
            data: { publishedVersionId: version.id, runAsId: actor.id, enabled: true }
        });
    // Publishing a live one again takes no new place.
    const maker = row.createdById ?? actor.id;
    await withRoom(maker, row.enabled ? [] : [switchedOnBy(maker)], publish);
    await armVersion(id, version.id, core.withoutPins(parsed.data));
    return [];
}

export async function setEnabled(actor: RunActor, id: string, enabled: boolean): Promise<void> {
    const row = await load(actor, id, true);
    if (enabled && !row.publishedVersionId) throw new AutomationAccessError("notPublished");
    const maker = row.createdById ?? actor.id;
    await withRoom(
        maker,
        enabled && !row.enabled ? [switchedOnBy(maker)] : [],
        (db) => db.automation.update({ where: { id }, data: { enabled } })
    );
    if (!enabled) return disarm(id);
    const version = await prisma.automationVersion.findUnique({
        where: { id: row.publishedVersionId! },
        select: { graph: true }
    });
    const graph = core.automationGraphSchema.safeParse(version?.graph);
    if (graph.success) await armVersion(id, row.publishedVersionId!, graph.data);
}

export async function updateSettings(
    actor: RunActor,
    id: string,
    settings: {
        name: string;
        description: string;
        mode: core.AutomationMode;
        maxRuns: number;
        rateLimit: number;
    }
): Promise<void> {
    await load(actor, id, true);
    await prisma.automation.update({ where: { id }, data: settings });
}

/** Whether it is offered as a scene in Places, and how its tile looks; null takes it off. */
export async function setScene(
    actor: RunActor,
    id: string,
    scene: core.Scene | null
): Promise<void> {
    await load(actor, id, true);
    await prisma.automation.update({
        where: { id },
        data: { sceneIcon: scene?.icon ?? null, sceneColor: scene?.color ?? null }
    });
}

/** The local network switch: administrators only, and every change is audited. */
export async function setLocalNetwork(actor: RunActor, id: string, allow: boolean): Promise<void> {
    const row = await load(actor, id, true);
    if (!(await mayAllowLocalNetwork(actor, row))) throw new AutomationAccessError("forbidden");
    if (row.allowLocalNetwork === allow) return;
    await prisma.automation.update({ where: { id }, data: { allowLocalNetwork: allow } });
    await recordAudit({
        actorId: actor.id,
        action: allow ? "automations.localNetwork.allowed" : "automations.localNetwork.blocked",
        targetType: "automation",
        targetId: id,
        metadata: { name: row.name },
        ...(row.orgId ? { orgId: row.orgId } : {})
    });
}

/**
 * A Watch alarm carried into this automation goes back to Watch switched off,
 * so it neither points at nothing nor starts announcing again unasked.
 */
/**
 * A copy of an automation on the same shelf, switched off and unpublished: the
 * draft is carried over without its pinned test samples, and anything that
 * needs its own say-so (reaching the local network, running as someone) is left
 * for the copy's owner to grant again. Webhook addresses derive from the new
 * id, so the copy never answers on the original's.
 */
export async function duplicateAutomation(
    actor: RunActor,
    id: string,
    nameFor: (name: string) => string
): Promise<string> {
    // A copy is a new automation: for an account holding the permission for some only, none.
    if (actor.scoped) throw new AutomationAccessError("forbidden");
    const row = await load(actor, id, true);
    const shelf: Shelf = { orgId: row.orgId, userId: row.orgId ? null : row.userId };
    if ((await prisma.automation.count({ where: shelfWhere(shelf) })) >= L.perShelf)
        throw new AutomationAccessError("limit");
    const parsed = core.automationGraphSchema.safeParse(row.draft);
    const extra = await prisma.automation.findUnique({
        where: { id },
        select: { folderId: true, tags: true }
    });
    const copy = await withRoom(actor.id, [madeBy(actor.id)], (db) => db.automation.create({
        data: {
            orgId: shelf.orgId,
            userId: shelf.userId,
            createdById: actor.id,
            name: nameFor(row.name).slice(0, core.AUTOMATION_LIMITS.nameLength),
            description: row.description,
            folderId: extra?.folderId ?? null,
            tags: extra?.tags ?? [],
            draft: (parsed.success ? core.withoutPins(parsed.data) : core.emptyGraph()) as object,
            mode: row.mode,
            maxRuns: row.maxRuns,
            rateLimit: row.rateLimit
        },
        select: { id: true }
    }));
    return copy.id;
}

export async function deleteAutomation(actor: RunActor, id: string): Promise<void> {
    const row = await load(actor, id, "manage");
    await prisma.$transaction([
        prisma.alarm.updateMany({
            where: { carriedToId: id },
            data: { carriedToId: null, enabled: false }
        }),
        prisma.automation.delete({ where: { id } })
    ]);
    // Nobody keeps looking at an automation that no longer exists.
    await dropGrantsFor("automation.automation", id);
    // A grant left behind would name nothing, so a failure here is only said.
    await clearAutomationAccess(id).catch((caught) =>
        console.error("polaris: an automation's access grants could not be cleared:", caught)
    );
    // Said in the audit trail, so an automation that is gone is never a mystery.
    await recordAudit({
        actorId: actor.id,
        action: "automations.deleted",
        targetType: "automation",
        targetId: id,
        metadata: { name: row.name },
        ...(row.orgId ? { orgId: row.orgId } : {})
    });
}

/** Run the published version by hand, through its first "Run by hand" trigger. */
export async function runNow(actor: RunActor, id: string): Promise<void> {
    const row = await load(actor, id, "run");
    if (!row.publishedVersionId || !row.enabled) throw new AutomationAccessError("notPublished");
    const trigger = await prisma.automationTrigger.findFirst({
        where: { automationId: id, eventType: "core.manual", versionId: row.publishedVersionId },
        select: { nodeId: true }
    });
    if (!trigger) throw new AutomationAccessError("noManualTrigger");
    await emitAutomationEvent("core.manual", {
        orgId: row.orgId,
        userId: row.userId,
        subjectKey: manualSubject(id, trigger.nodeId),
        payload: { by: actor.id, kind: "manual" },
        dedupeKey: randomUUID()
    });
    await kickIntake();
}

export async function cancelRunFor(actor: RunActor, runId: string): Promise<void> {
    const run = await prisma.automationRun.findUnique({
        where: { id: runId },
        select: { automationId: true }
    });
    if (!run) throw new AutomationAccessError("notFound");
    await load(actor, run.automationId, "run");
    await cancelRun(runId, "cancelledByPerson");
}
