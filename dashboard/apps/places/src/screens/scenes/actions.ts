"use server";

/**
 * The scenes strip. Seeing and pressing one takes operating the house's devices
 * and, per scene, being allowed to run that automation by hand.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { guard } from "../../lib/action-guard";
import { currentPlace } from "../../lib/current-place";
import { requireHome, requireHomeReach } from "../../lib/access";
import {
    scenes,
    type RestoreProblem,
    type SceneCandidate,
    type SceneChangeRefusal,
    type SceneView
} from "../../lib/scenes";

export interface SceneStripData {
    readonly scenes: SceneView[];
    /** Automations that could be scenes here and are not yet. */
    readonly candidates: SceneCandidate[];
    /** Whether the reader may write an automation, so the empty strip can offer it. */
    readonly canCreate: boolean;
}

export async function listScenesAction(
    placeId: unknown
): Promise<{ data?: SceneStripData; error?: string }> {
    const { user, install, canControl, canManage } = await requireHomeReach();
    const asked = z.string().uuid().safeParse(placeId);
    if (!canControl || !asked.success) return { data: { scenes: [], candidates: [], canCreate: false } };
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        const here = current.id === asked.data ? current.id : null;
        const [list, candidates] = await Promise.all([
            scenes.list(install.id, user.id, here),
            here ? scenes.candidates(user.id, here) : []
        ]);
        return { list, candidates };
    });
    if (!result.value) return { error: result.error };
    const { list, candidates } = result.value;
    return { data: { scenes: list, candidates, canCreate: canManage } };
}

export async function setSceneActiveAction(
    id: unknown,
    on: unknown
): Promise<{ problems?: RestoreProblem[]; error?: string }> {
    const { user, install } = await requireHome("home.control");
    const parsed = z.tuple([z.string().uuid(), z.boolean()]).safeParse([id, on]);
    if (!parsed.success) return {};
    const [sceneId, active] = parsed.data;
    const actor = { id: user.id, name: user.name };
    const result = await guard(async () => {
        if (!active) return scenes.deactivate(install.id, actor, sceneId);
        await scenes.activate(install.id, actor, sceneId);
        return [];
    });
    if (result.error) return { error: result.error };
    await host.auditService.recordAudit({
        actorId: user.id,
        action: active ? "places.scene.activate" : "places.scene.deactivate",
        targetType: "placeAutomation",
        targetId: sceneId
    });
    return { problems: result.value };
}

/** The audit action each change is recorded as, written out so the catalog names each one. */
const SCENE_CHANGE_AUDIT = {
    mark: "places.scene.mark",
    publish: "places.scene.publish",
    enable: "places.scene.enable"
} as const;

/** Mark it as a scene, publish it or switch it on; the automations permission is checked host-side. */
export async function changeSceneCandidateAction(
    id: unknown,
    change: unknown
): Promise<{ refused?: SceneChangeRefusal | "invalid"; error?: string }> {
    const { user } = await requireHome("home.control");
    const parsed = z
        .tuple([z.string().uuid(), z.enum(["mark", "publish", "enable"])])
        .safeParse([id, change]);
    if (!parsed.success) return { refused: "invalid" };
    const [automationId, asked] = parsed.data;
    const result = await guard(() => scenes.change(user.id, automationId, asked));
    if (result.error) return { error: result.error };
    if (result.value) return { refused: result.value };
    await host.auditService.recordAudit({
        actorId: user.id,
        action: SCENE_CHANGE_AUDIT[asked],
        targetType: "placeAutomation",
        targetId: automationId
    });
    return {};
}
