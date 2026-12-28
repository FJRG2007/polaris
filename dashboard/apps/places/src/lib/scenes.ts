/**
 * Scenes: automations offered as quick actions that can be turned on and off.
 *
 * On runs the automation as its Run button does, after keeping how every device
 * and camera it touches looked. Off ends what it still has going and puts those
 * back. Server-only.
 */

import { actInOrder } from "./step-batch";
import { placesLimit } from "./limit";
import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { listDevices } from "./devices";
import { host } from "@polaris/app-host";
import { HomeError } from "./home-error";
import * as auto from "./automation-kinds";
import * as restore from "./scene-restore";
import * as nodes from "./automation-nodes";
import { parseTarget } from "./privacy-kinds";
import { targetScope } from "./automation-scope";
import type { DeviceView } from "./device-kinds";
import { LEGACY_PREFIX } from "./automation-central";

export interface SceneSource {
    readonly id: string;
    readonly name: string;
    readonly icon: string;
    readonly color: string;
    readonly graph: core.AutomationGraph;
}

export interface CandidateSource {
    readonly id: string;
    readonly name: string;
    readonly marked: boolean;
    readonly published: boolean;
    readonly enabled: boolean;
    readonly canEdit: boolean;
    readonly graph: core.AutomationGraph;
}

export type SceneCandidate = Omit<CandidateSource, "graph">;
export type SceneChange = "mark" | "publish" | "enable";
export type SceneChangeRefusal = "forbidden" | "notReady";

export interface CameraSnapshot {
    readonly id: string;
    readonly name: string;
    readonly privacy: boolean;
}

export const snapshotSchema = z.object({
    devices: z.array(z.custom<restore.DeviceSnapshot>((value) => !!value)),
    cameras: z.array(z.object({ id: z.string(), name: z.string(), privacy: z.boolean() }))
});
export type SceneSnapshot = z.infer<typeof snapshotSchema>;

export interface Activation {
    readonly automationId: string;
    readonly deviceIds: readonly string[];
    readonly snapshot: unknown;
}

export interface ScenePorts {
    automations(userId: string, keep: readonly string[]): Promise<readonly SceneSource[]>;
    /** The account's Places limit; absent or null for none. */
    limit?(userId: string): Promise<core.ResolvedScope | null>;
    candidates(
        userId: string,
        placeId: string,
        stepTypes: readonly string[]
    ): Promise<readonly CandidateSource[]>;
    change(userId: string, id: string, change: SceneChange): Promise<SceneChangeRefusal | null>;
    legacyGraphs(refs: readonly string[]): Promise<readonly core.AutomationGraph[]>;
    run(userId: string, id: string): Promise<void>;
    stop(userId: string, id: string): Promise<void>;
    scope(installedAppId: string, placeId: string): Promise<auto.TargetScope>;
    cameraIds(installedAppId: string, target: string): Promise<string[]>;
    devices(installedAppId: string): Promise<DeviceView[]>;
    cameras(installedAppId: string, ids: readonly string[]): Promise<CameraSnapshot[]>;
    act(
        installedAppId: string,
        deviceId: string,
        step: restore.RestoreStep,
        by: string
    ): Promise<void>;
    /** False when the camera could not be switched. */
    privacy(installedAppId: string, cameraId: string, on: boolean): Promise<boolean>;
    store: {
        list(installedAppId: string): Promise<readonly Activation[]>;
        /** Keep this one, dropping every other that touches the same things. */
        save(installedAppId: string, activatedById: string, row: Activation): Promise<void>;
        remove(installedAppId: string, automationId: string): Promise<void>;
    };
}

export interface SceneView {
    readonly id: string;
    readonly name: string;
    readonly icon: core.SceneIcon;
    readonly color: core.SceneColor;
    readonly active: boolean;
}

export interface SceneActor {
    readonly id: string;
    readonly name: string;
}

export interface RestoreProblem {
    readonly name: string;
    readonly reason: restore.RestoreFailure;
}

const DEVICE_NODE = nodes.stepNodeType("device");
const PRIVACY_NODE = nodes.stepNodeType("privacy");
const RUN_NODE = nodes.stepNodeType("run");
const PLACES_NODES = [DEVICE_NODE, PRIVACY_NODE, RUN_NODE];
/** How far "run another automation" is followed, as the engine itself stops. */
const MAX_DEPTH = 4;

const config = z
    .object({
        placeId: z.string(),
        deviceId: z.string().catch(""),
        target: z.string().catch(""),
        automationId: z.string().catch("")
    })
    .passthrough();

function placeSteps(graph: core.AutomationGraph) {
    return graph.nodes.flatMap((node) => {
        if (node.enabled === false || !PLACES_NODES.includes(node.type)) return [];
        const read = config.safeParse(node.config);
        return read.success ? [{ type: node.type, config: read.data }] : [];
    });
}

/** Whether a scene belongs on a place's strip: one of its steps is there. */
function atPlace(source: Pick<SceneSource, "graph">, placeId: string): boolean {
    return placeSteps(source.graph).some((step) => step.config.placeId === placeId);
}

/** The scene somebody named: by id, or by name whatever its casing. */
export function pickScene(list: readonly SceneView[], asked: string): SceneView | string {
    const byId = list.find((scene) => scene.id === asked);
    if (byId) return byId;
    const wanted = asked.trim().toLocaleLowerCase();
    const named = list.filter((scene) => scene.name.trim().toLocaleLowerCase() === wanted);
    if (named.length === 1) return named[0]!;
    return named.length === 0
        ? "No scene has that name. places_scenes lists them."
        : "More than one scene has that name. Use its id from places_scenes.";
}

export function createScenes(ports: ScenePorts) {
    /** Every device and camera the steps of these graphs reach. */
    async function touched(installedAppId: string, graph: core.AutomationGraph) {
        const devices = new Set<string>();
        const cameras = new Set<string>();
        const seen = new Set<string>();
        let graphs: readonly core.AutomationGraph[] = [graph];
        for (let depth = 0; graphs.length > 0 && depth <= MAX_DEPTH; depth += 1) {
            const calls: string[] = [];
            for (const step of graphs.flatMap(placeSteps)) {
                if (step.type === DEVICE_NODE) {
                    const block = { ...step.config, kind: "device" } as unknown as Extract<
                        auto.Step,
                        { kind: "device" }
                    >;
                    const scope = await ports.scope(installedAppId, step.config.placeId);
                    const resolved = auto.resolveTargets(block, scope);
                    for (const id of auto.deviceTargets(resolved)) devices.add(id);
                } else if (step.type === PRIVACY_NODE) {
                    for (const id of await ports.cameraIds(installedAppId, step.config.target))
                        cameras.add(id);
                } else if (!seen.has(step.config.automationId)) {
                    seen.add(step.config.automationId);
                    calls.push(`${LEGACY_PREFIX}${step.config.automationId}`);
                }
            }
            graphs = calls.length > 0 ? await ports.legacyGraphs(calls) : [];
        }
        return { devices: [...devices], cameras: [...cameras] };
    }

    /** The automations this person may run here: under a limit, only those
     *  whose every Places step is at a place they may operate. */
    async function runnable(userId: string, keep: readonly string[]) {
        const [sources, limit] = await Promise.all([
            ports.automations(userId, keep),
            ports.limit?.(userId) ?? null
        ]);
        if (!limit) return sources;
        return sources.filter((source) =>
            placeSteps(source.graph).every((step) =>
                limit.get(step.config.placeId)?.has("control")
            )
        );
    }

    async function list(
        installedAppId: string,
        userId: string,
        /** Only those with a step here; null for every place. */
        placeId: string | null
    ): Promise<SceneView[]> {
        const on = new Set(
            (await ports.store.list(installedAppId)).map((row) => row.automationId)
        );
        const sources = await runnable(userId, [...on]);
        return sources
            .filter((source) =>
                placeId ? atPlace(source, placeId) : placeSteps(source.graph).length > 0
            )
            .map((source) => ({
                id: source.id,
                name: source.name,
                icon: core.sceneIconSchema.catch(core.SCENE_ICONS[0]).parse(source.icon),
                color: core.sceneColorSchema.catch(core.SCENE_COLORS[0]).parse(source.color),
                active: on.has(source.id)
            }));
    }

    /** Automations with a step at this place that are not on its strip yet. */
    async function candidates(userId: string, placeId: string): Promise<SceneCandidate[]> {
        return (await ports.candidates(userId, placeId, PLACES_NODES))
            .filter((source) => atPlace(source, placeId))
            .map(({ graph: _graph, ...candidate }) => candidate);
    }

    /** The scene this person may run, or the same refusal whether it exists or not. */
    async function find(userId: string, id: string, keep: readonly string[]) {
        const source = (await runnable(userId, keep)).find((row) => row.id === id);
        if (!source) throw new HomeError("That automation is not here");
        return source;
    }

    async function activate(
        installedAppId: string,
        actor: SceneActor,
        id: string
    ): Promise<void> {
        const active = await ports.store.list(installedAppId);
        // Already on: what is kept is from before it, and must stay that.
        if (active.some((row) => row.automationId === id)) return;
        const source = await find(actor.id, id, []);
        const reach = await touched(installedAppId, source.graph);
        const wanted = new Set(reach.devices);
        const snapshot: SceneSnapshot = {
            devices: (await ports.devices(installedAppId))
                .filter((device) => wanted.has(device.id))
                .map(restore.snapshotOf),
            cameras: await ports.cameras(installedAppId, reach.cameras)
        };
        // Before anything is kept: a run that is refused leaves no scene "on".
        await ports.run(actor.id, id);
        await ports.store.save(installedAppId, actor.id, {
            automationId: id,
            deviceIds: [...reach.devices, ...reach.cameras],
            snapshot
        });
    }

    /** Turn it off. What could not be put back is answered, never thrown. */
    async function deactivate(
        installedAppId: string,
        actor: SceneActor,
        id: string
    ): Promise<RestoreProblem[]> {
        const row = (await ports.store.list(installedAppId)).find(
            (entry) => entry.automationId === id
        );
        if (!row) return [];
        const source = await find(actor.id, id, [id]);
        await ports.stop(actor.id, id);
        const snapshot = snapshotSchema.safeParse(row.snapshot);
        const problems: RestoreProblem[] = [];
        if (snapshot.success) {
            const now = new Map(
                (await ports.devices(installedAppId)).map((device) => [device.id, device])
            );
            await Promise.all(
                snapshot.data.devices.map(async (was) => {
                    const plan = restore.planRestore(was, now.get(was.id));
                    if ("failure" in plan) {
                        problems.push({ name: was.name, reason: plan.failure });
                        return;
                    }
                    try {
                        // One device's steps in order: on before how bright.
                        await actInOrder(plan.steps, (step) =>
                            ports.act(installedAppId, was.id, step, source.name)
                        );
                    } catch (error) {
                        console.error("places: a scene could not put a device back:", error);
                        problems.push({ name: was.name, reason: "refused" });
                    }
                })
            );
            const cameras = await ports.cameras(
                installedAppId,
                snapshot.data.cameras.map((camera) => camera.id)
            );
            await Promise.all(
                snapshot.data.cameras.map(async (was) => {
                    const camera = cameras.find((entry) => entry.id === was.id);
                    if (!camera) problems.push({ name: was.name, reason: "gone" });
                    else if (
                        camera.privacy !== was.privacy &&
                        !(await ports.privacy(installedAppId, was.id, was.privacy).catch(() => false))
                    )
                        problems.push({ name: was.name, reason: "refused" });
                })
            );
        }
        await ports.store.remove(installedAppId, id);
        return problems.sort((left, right) => left.name.localeCompare(right.name));
    }

    return { list, candidates, change: ports.change, activate, deactivate };
}

export const scenes = createScenes({
    automations: (userId, keep) => host.automations.sceneAutomations(userId, keep),
    limit: placesLimit,
    candidates: (userId, placeId, stepTypes) =>
        host.automations.sceneCandidates(userId, placeId, stepTypes),
    change: (userId, id, change) => host.automations.changeSceneAutomation(userId, id, change),
    legacyGraphs: (refs) => host.automations.publishedGraphsForLegacy(refs),
    run: (userId, id) => host.automations.runSceneAutomation(userId, id),
    stop: (userId, id) => host.automations.stopSceneAutomation(userId, id),
    scope: targetScope,
    async cameraIds(installedAppId, raw) {
        const target = parseTarget(raw);
        if (!target) return [];
        return (await import("./privacy")).camerasFor(installedAppId, target);
    },
    devices: (installedAppId) => listDevices(installedAppId),
    cameras: (installedAppId, ids) =>
        prisma.camera.findMany({
            where: { installedAppId, id: { in: [...ids] } },
            select: { id: true, name: true, privacy: true }
        }),
    async act(installedAppId, deviceId, step, by) {
        const devices = await import("./devices");
        await devices.actOnDevice(installedAppId, deviceId, step.action, by, step.command);
    },
    async privacy(installedAppId, cameraId, on) {
        const { switchPrivacy } = await import("./privacy");
        const results = await switchPrivacy(installedAppId, { kind: "camera", id: cameraId }, on);
        return results.length > 0 && results.every((row) => !row.failure);
    },
    store: {
        list: (installedAppId) =>
            prisma.placeSceneActivation.findMany({
                where: { installedAppId },
                select: { automationId: true, deviceIds: true, snapshot: true }
            }),
        async save(installedAppId, activatedById, row) {
            const deviceIds = [...row.deviceIds];
            await prisma.$transaction([
                prisma.placeSceneActivation.deleteMany({
                    where: {
                        installedAppId,
                        OR: [
                            { automationId: row.automationId },
                            { deviceIds: { hasSome: deviceIds } }
                        ]
                    }
                }),
                prisma.placeSceneActivation.create({
                    data: {
                        installedAppId,
                        activatedById,
                        automationId: row.automationId,
                        deviceIds,
                        snapshot: JSON.parse(JSON.stringify(row.snapshot))
                    }
                })
            ]);
        },
        async remove(installedAppId, automationId) {
            await prisma.placeSceneActivation.deleteMany({
                where: { installedAppId, automationId }
            });
        }
    }
});
