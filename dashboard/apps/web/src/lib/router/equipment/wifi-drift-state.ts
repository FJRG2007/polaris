/**
 * How many times in a row putting a router's saved Wi-Fi on a controller failed, and
 * when to try again. Kept as a setting so a restart does not reset the backoff.
 */

import { z } from "zod";
import { backoffMs, STUCK_AFTER } from "./wifi-drift";
import { getSetting, setSetting } from "@/lib/setting-store";

const stateSchema = z.record(
    z.string(),
    z.object({ name: z.string(), fails: z.number().int().min(0), nextAt: z.number() })
);
export type DriftState = z.infer<typeof stateSchema>;

export const driftKey = (routerId: string) => `router.equipment.wifi-drift.${routerId}`;

export async function readDrift(routerId: string): Promise<DriftState> {
    const raw = await getSetting(driftKey(routerId));
    if (!raw) return {};
    try {
        const parsed = stateSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

/** Records one attempt on a controller: a success forgets it, a failure waits longer. */
export async function noteAttempt(
    routerId: string,
    controllerId: string,
    name: string,
    ok: boolean,
    now: number = Date.now()
): Promise<void> {
    const state = { ...(await readDrift(routerId)) };
    if (ok) {
        if (!state[controllerId]) return;
        delete state[controllerId];
    } else {
        const fails = (state[controllerId]?.fails ?? 0) + 1;
        state[controllerId] = { name, fails, nextAt: now + backoffMs(fails) };
    }
    await setSetting(driftKey(routerId), Object.keys(state).length ? JSON.stringify(state) : null);
}

/** Forgets a controller's failures: its Wi-Fi got on, or it is gone. */
export async function forgetDrift(routerId: string, controllerId: string): Promise<void> {
    await noteAttempt(routerId, controllerId, "", true);
}

/** Controllers the saved Wi-Fi keeps failing to reach, by name. */
export async function stuckControllers(routerId: string): Promise<string[]> {
    return Object.values(await readDrift(routerId))
        .filter((one) => one.fails >= STUCK_AFTER)
        .map((one) => one.name);
}
