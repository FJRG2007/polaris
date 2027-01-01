/**
 * Which ports of each router a Starlink router is behind, as last seen in its ARP
 * table. Kept, so screens that never ask the router know it too.
 *
 * Server-only.
 */

import { starlinkGateways } from "./rules";
import { getSetting, setSetting } from "@/lib/setting-store";

const keyOf = (routerId: string) => `router.starlink.ports.${routerId}`;

export async function detectedStarlinkPorts(routerId: string): Promise<ReadonlySet<string>> {
    try {
        const parsed = JSON.parse((await getSetting(keyOf(routerId))) ?? "[]") as unknown;
        return new Set(
            Array.isArray(parsed)
                ? parsed.filter((one): one is string => typeof one === "string")
                : []
        );
    } catch {
        return new Set();
    }
}

/** Look again at the gateways of a router's lines, and keep what was found. */
export async function noteStarlinkPorts(
    routerId: string,
    gateways: ReadonlyMap<string, string>,
    arp: readonly Readonly<Record<string, string | undefined>>[]
): Promise<ReadonlySet<string>> {
    const before = [...(await detectedStarlinkPorts(routerId))].sort();
    const found = starlinkGateways(gateways, arp, before);
    if (found.join() !== before.join())
        await setSetting(keyOf(routerId), JSON.stringify(found)).catch(() => undefined);
    return new Set(found);
}
