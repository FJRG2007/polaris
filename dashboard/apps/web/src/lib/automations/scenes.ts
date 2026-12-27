/**
 * Scenes: automations an app offers as quick actions (`sceneIcon` set). Who sees
 * and runs one is who may run it by hand here; nothing is widened.
 */

import { z } from "zod";
import * as access from "./access";
import { prisma } from "@polaris/db";
import * as service from "./service";
import * as core from "@polaris/core";
import { mayEditShelf, mayReadShelf } from "./runner";
import type { RunActor } from "./types";
import { cancelRun, loadGraphs } from "./engine";

const L = core.AUTOMATION_LIMITS;
const uuid = z.string().uuid();

export interface SceneRow {
    readonly id: string;
    readonly name: string;
    readonly icon: string;
    readonly color: string;
    readonly graph: core.AutomationGraph;
}

async function actorOf(userId: string): Promise<RunActor | null> {
    const user = await prisma.user.findUnique({
        where: { id: uuid.parse(userId) },
        select: { id: true, isAdmin: true, bannedAt: true, disabledAt: true }
    });
    if (!user || user.bannedAt || user.disabledAt) return null;
    const actor = { id: user.id, isAdmin: user.isAdmin };
    if (await access.mayUseAll(actor)) return actor;
    return (await access.mayUseAny(actor)) ? { ...actor, scoped: true } : null;
}

/**
 * The scenes this account may run, oldest first. `keep` names ones that are on:
 * they stay listed after being unmarked or switched off, so they can be turned off.
 */
export async function sceneAutomations(
    userId: string,
    keep: readonly string[] = []
): Promise<SceneRow[]> {
    const actor = await actorOf(userId);
    if (!actor) return [];
    const rows = await prisma.automation.findMany({
        where: {
            publishedVersionId: { not: null },
            AND: [
                {
                    OR: [
                        { sceneIcon: { not: null }, enabled: true },
                        { id: { in: z.array(uuid).max(L.perShelf).parse(keep) } }
                    ]
                },
                {
                    OR: [
                        { orgId: null, userId: actor.id },
                        {
                            org: {
                                OR: [
                                    { ownerId: actor.id },
                                    { members: { some: { userId: actor.id } } }
                                ]
                            }
                        }
                    ]
                }
            ]
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: L.perShelf,
        select: {
            id: true,
            name: true,
            sceneIcon: true,
            sceneColor: true,
            orgId: true,
            userId: true,
            publishedVersionId: true
        }
    });
    const allowed: typeof rows = [];
    // One shelf is asked once, unless the grant is per automation.
    const shelves = new Map<string, boolean>();
    for (const row of rows) {
        const key = actor.scoped ? row.id : (row.orgId ?? "own");
        let may = shelves.get(key);
        if (may === undefined) {
            may = actor.scoped
                ? (await access.mayUseOne(actor, row.id)) && (await mayEditShelf(actor, row))
                : await mayEditShelf(actor, row);
            shelves.set(key, may);
        }
        if (may) allowed.push(row);
    }
    const graphs = await loadGraphs(allowed.map((row) => row.publishedVersionId!));
    return allowed.flatMap((row) => {
        const graph = graphs.get(row.publishedVersionId!);
        if (!graph || !graph.nodes.some((node) => node.type === "core.manual")) return [];
        const icon = row.sceneIcon ?? core.SCENE_ICONS[0];
        const color = row.sceneColor ?? core.SCENE_COLORS[0];
        return [{ id: row.id, name: row.name, icon, color, graph }];
    });
}

/** How many not-yet-scenes one screen offers. */
const CANDIDATES = 20;

export interface SceneCandidateRow {
    readonly id: string;
    readonly name: string;
    /** Already marked "Show as a scene". */
    readonly marked: boolean;
    /** False for a draft, and for edits that add what a scene needs but are not published. */
    readonly published: boolean;
    readonly enabled: boolean;
    readonly canEdit: boolean;
    readonly graph: core.AutomationGraph;
}

const byHand = (graph: core.AutomationGraph, stepTypes: readonly string[]) =>
    graph.nodes.some((node) => node.type === "core.manual") &&
    graph.nodes.some((node) => stepTypes.includes(node.type));

/**
 * Automations with a Run by hand trigger and one of `stepTypes` at `placeId`
 * that are not offered as scenes yet: unmarked, unpublished or switched off.
 */
export async function sceneCandidates(
    userId: string,
    placeId: string,
    stepTypes: readonly string[]
): Promise<SceneCandidateRow[]> {
    const actor = await actorOf(userId);
    if (!actor) return [];
    const types = z.array(z.string().max(120)).max(20).parse(stepTypes);
    const has = (node: object) => ({ draft: { path: ["nodes"], array_contains: [node] } });
    const rows = await prisma.automation.findMany({
        where: {
            AND: [
                { OR: [{ sceneIcon: null }, { publishedVersionId: null }, { enabled: false }] },
                has({ type: "core.manual" }),
                { OR: types.map((type) => has({ type, config: { placeId: uuid.parse(placeId) } })) },
                {
                    OR: [
                        { userId: actor.id, orgId: null },
                        {
                            org: {
                                OR: [
                                    { ownerId: actor.id },
                                    { members: { some: { userId: actor.id } } }
                                ]
                            }
                        }
                    ]
                }
            ]
        },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: CANDIDATES,
        select: {
            id: true,
            name: true,
            sceneIcon: true,
            enabled: true,
            orgId: true,
            userId: true,
            publishedVersionId: true,
            draft: true
        }
    });
    const graphs = await loadGraphs(
        rows.flatMap((row) => (row.publishedVersionId ? [row.publishedVersionId] : []))
    );
    const found: SceneCandidateRow[] = [];
    for (const row of rows) {
        if (actor.scoped && !(await access.mayUseOne(actor, row.id))) continue;
        if (!(await mayReadShelf(actor, row))) continue;
        const live = row.publishedVersionId ? graphs.get(row.publishedVersionId) : undefined;
        const published = !!live && byHand(live, types);
        const draft = core.automationGraphSchema.safeParse(row.draft);
        const graph = published ? live! : draft.success ? draft.data : null;
        if (!graph || !byHand(graph, types)) continue;
        found.push({
            id: row.id,
            name: row.name,
            marked: row.sceneIcon !== null,
            published,
            enabled: row.enabled,
            canEdit: await mayEditShelf(actor, row),
            graph
        });
    }
    return found;
}

export type SceneChange = "mark" | "publish" | "enable";
export type SceneChangeRefusal = "forbidden" | "notReady";

/** One step towards being a scene, through the same checks the editor's controls run. */
export async function changeSceneAutomation(
    userId: string,
    id: string,
    change: SceneChange
): Promise<SceneChangeRefusal | null> {
    const actor = await actorOf(userId);
    if (!actor) return "forbidden";
    const target = uuid.parse(id);
    try {
        if (actor.scoped && !(await access.mayUseOne(actor, target))) return "forbidden";
        if (change === "publish")
            return (await service.publishAutomation(actor, target)).length > 0 ? "notReady" : null;
        if (change === "enable") await service.setEnabled(actor, target, true);
        else
            await service.setScene(actor, target, {
                icon: core.SCENE_ICONS[0],
                color: core.SCENE_COLORS[0]
            });
        return null;
    } catch (error) {
        if (!(error instanceof service.AutomationAccessError)) throw error;
        return error.code === "forbidden" || error.code === "notFound" ? "forbidden" : "notReady";
    }
}

/** The published graphs of the automations an app's older ids now stand for. */
export async function publishedGraphsForLegacy(
    legacyRefs: readonly string[]
): Promise<core.AutomationGraph[]> {
    const rows = await prisma.automation.findMany({
        where: {
            legacyRef: { in: z.array(z.string().max(120)).max(L.perShelf).parse(legacyRefs) },
            enabled: true,
            publishedVersionId: { not: null }
        },
        select: { publishedVersionId: true }
    });
    const graphs = await loadGraphs(rows.map((row) => row.publishedVersionId!));
    return [...graphs.values()];
}

/** Run it by hand, as the editor's Run now does. */
export async function runSceneAutomation(userId: string, id: string): Promise<void> {
    const actor = await actorOf(userId);
    if (!actor) throw new service.AutomationAccessError("forbidden");
    await service.runNow(actor, uuid.parse(id));
}

/** End what it still has going, so a waiting step does not act after it is turned off. */
export async function stopSceneAutomation(userId: string, id: string): Promise<void> {
    const actor = await actorOf(userId);
    if (!actor) throw new service.AutomationAccessError("forbidden");
    await service.load(actor, uuid.parse(id), true);
    const runs = await prisma.automationRun.findMany({
        where: { automationId: id, test: false, status: { in: [...core.ACTIVE_RUN_STATUSES] } },
        select: { id: true },
        take: L.perShelf
    });
    for (const run of runs) await cancelRun(run.id, "cancelledByPerson");
}
