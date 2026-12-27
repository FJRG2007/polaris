"use server";

/**
 * The scenes strip. Seeing and pressing one takes operating the house's devices
 * and, per scene, being allowed to run that automation by hand.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { guard, overLimit } from "../../lib/action-guard";
import { currentPlace } from "../../lib/current-place";
import { requireHome, requireHomeReach } from "../../lib/access";
import { scenes, type RestoreProblem, type SceneView } from "../../lib/scenes";

export interface SceneStripData {
    readonly scenes: SceneView[];
    /** Whether the reader may write an automation, so the empty strip can offer it. */
    readonly canCreate: boolean;
}

export async function listScenesAction(
    placeId: unknown
): Promise<{ data?: SceneStripData; error?: string }> {
    const { user, install, canControl, canManage } = await requireHomeReach();
    const asked = z.string().uuid().safeParse(placeId);
    if (!canControl || !asked.success) return { data: { scenes: [], canCreate: false } };
    const result = await guard(async () => {
        const { current } = await currentPlace(install.id);
        return scenes.list(install.id, user.id, current.id === asked.data ? current.id : null);
    });
    if (!result.value) return { error: result.error };
    return { data: { scenes: result.value, canCreate: canManage } };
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
    const over = await overLimit(user.id, "control", { automation: sceneId });
    if (over) return { error: over };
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
