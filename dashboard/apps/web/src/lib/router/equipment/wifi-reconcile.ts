/**
 * Puts a router's saved Wi-Fi on its controllers when it is not there, without a
 * click: an Apply that failed on the controller (or a controller added later)
 * leaves the networks saved and nothing else would ever push them.
 *
 * It takes the path the Apply button takes for the controller
 * (`applyToStoredController`) for the missing networks only. The router is not
 * touched, and networks already on the controller are not written again.
 */

import type { Transport } from "./transport";
import type { NetworkPlan } from "./networks";
import type { StoredEquipment } from "./schema";
import { controllerOf, EquipmentRefusal, storedEquipment } from "./service";
import {
    applyToStoredController,
    holdingRouter,
    readUnifiMap,
    storedPasswords,
    storedPlan
} from "./network-service";
import { readWlans } from "./unifi";
import { wifiToReapply } from "./wifi-drift";
import { noteAttempt, readDrift } from "./wifi-drift-state";

/** The scheduler's pass. A controller that does not answer waits out its backoff. */
export async function reconcileSavedWifi(
    transport?: Transport,
    now: number = Date.now()
): Promise<{ applied: number; failed: number }> {
    let applied = 0;
    let failed = 0;
    const all = await storedEquipment();
    const controllers = all.filter((one) => one.kind === "unifi");
    if (controllers.length === 0) return { applied, failed };
    for (const router of all) {
        if (router.kind !== "routeros") continue;
        try {
            const plan = await storedPlan(router.id);
            if (!plan.networks.some((one) => one.wifi)) continue;
            const [passwords, drift] = await Promise.all([
                storedPasswords(router.id),
                readDrift(router.id)
            ]);
            for (const controller of controllers) {
                if ((drift[controller.id]?.nextAt ?? 0) > now) continue;
                const missing = await missingOn(router.id, controller, plan, passwords, transport);
                if (!missing || missing.length === 0) continue;
                try {
                    await holdingRouter(router.id, () =>
                        applyToStoredController(
                            router.id,
                            controller,
                            plan,
                            passwords,
                            transport,
                            new Set(missing)
                        )
                    );
                    await noteAttempt(router.id, controller.id, controller.name, true, now);
                    applied += 1;
                } catch (error) {
                    // A change in progress on this router is not a failure: next pass.
                    if (error instanceof EquipmentRefusal && error.code === "locked") continue;
                    console.error("polaris: saved Wi-Fi could not be put on a controller:", error);
                    await noteAttempt(router.id, controller.id, controller.name, false, now);
                    failed += 1;
                }
            }
        } catch (error) {
            console.error("polaris: saved Wi-Fi could not be checked:", error);
            failed += 1;
        }
    }
    return { applied, failed };
}

/** The saved networks the controller lacks, or null when it cannot be asked. */
async function missingOn(
    routerId: string,
    controller: StoredEquipment,
    plan: NetworkPlan,
    passwords: Record<string, string>,
    transport?: Transport
): Promise<string[] | null> {
    try {
        const wlans = readWlans(await controllerOf(controller, transport).wlans());
        const map = await readUnifiMap(routerId, controller.id);
        return wifiToReapply(plan, map, new Set(wlans.map((one) => one.id)), passwords);
    } catch (error) {
        console.error("polaris: a controller's Wi-Fi networks could not be listed:", error);
        return null;
    }
}
