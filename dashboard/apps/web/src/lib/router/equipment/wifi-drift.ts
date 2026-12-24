/**
 * Saved Wi-Fi that never reached a controller. Pure: what the reconcile decides on.
 */

import type { NetworkPlan } from "./networks";

/** What is kept of one router's networks on a controller: their records' ids. */
export type WifiMap = Readonly<Record<string, { network: string; wlan?: string }>>;

/** After this many failures in a row the Router screen says the Wi-Fi is not applied. */
export const STUCK_AFTER = 3;
const BASE_BACKOFF_MS = 2 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;

/** How long to leave a controller alone after `fails` failures in a row. */
export function backoffMs(fails: number): number {
    if (fails <= 0) return 0;
    return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(fails - 1, 10));
}

/**
 * The networks whose saved Wi-Fi is not on the controller: it was never made (no
 * record in the map) or the record is gone from the controller. A network without
 * a password cannot be made, and one already there is left alone.
 */
export function wifiToReapply(
    plan: NetworkPlan,
    map: WifiMap,
    wlanIds: ReadonlySet<string>,
    passwords: Readonly<Record<string, string>>
): string[] {
    return plan.networks
        .filter((one) => one.wifi && passwords[one.id])
        .filter((one) => {
            const wlan = map[one.id]?.wlan;
            return !wlan || !wlanIds.has(wlan);
        })
        .map((one) => one.id);
}
