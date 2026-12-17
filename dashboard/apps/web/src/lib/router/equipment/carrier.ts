/**
 * What a plan's networks ride on inside the router: the bridge its ports belong to,
 * whatever it is called, or the port itself when it belongs to none.
 *
 * Pure.
 */

import type { RosRecord } from "./routeros";
import type { NetworkPlan } from "./networks";

type Ported = Pick<NetworkPlan, "bridge" | "trunkPorts" | "serverPort" | "networks">;

/** Whether the networks ride on a port of their own instead of on a bridge. */
export function ridesOnPort(plan: Pick<NetworkPlan, "bridge" | "trunkPorts">): boolean {
    return plan.trunkPorts.includes(plan.bridge);
}

/**
 * The interface the plan's networks are put on. `noBridge` when no port says which of
 * the router's bridges it is, `portsApart` when the ports chosen do not share one.
 */
export function carrierOf(
    plan: Ported,
    bridges: readonly RosRecord[],
    members: readonly RosRecord[]
): { readonly name: string } | { readonly refusal: "noBridge" | "portsApart" } {
    const home = new Map(members.map((one) => [one.interface ?? "", one.bridge ?? ""]));
    const access = plan.networks.flatMap((one) => one.accessPorts);
    const server =
        plan.serverPort && plan.networks.some((one) => one.polarisReach) ? [plan.serverPort] : [];
    const ports = [...new Set([...plan.trunkPorts, ...server, ...access])];
    const on = new Set(ports.flatMap((port) => home.get(port) || []));
    const loose = ports.filter((port) => !home.get(port));
    // One port alone carries every network tagged, with nothing to filter on the way.
    const [alone] = loose;
    if (
        alone !== undefined &&
        ports.length === 1 &&
        access.length === 0 &&
        plan.trunkPorts.includes(alone)
    )
        return { name: alone };
    if (on.size > 1 || loose.length > 0) return { refusal: "portsApart" };
    const [bridge] = on;
    if (bridge !== undefined) return { name: bridge };
    const names = bridges.flatMap((one) => one.name || []);
    if (names.includes(plan.bridge)) return { name: plan.bridge };
    return names.length === 1 ? { name: names[0]! } : { refusal: "noBridge" };
}
