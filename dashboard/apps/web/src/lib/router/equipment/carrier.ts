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

/** Every port the plan puts a network on. */
function portsOf(plan: Ported): string[] {
    const server =
        plan.serverPort && plan.networks.some((one) => one.polarisReach) ? [plan.serverPort] : [];
    return [
        ...new Set([
            ...plan.trunkPorts,
            ...server,
            ...plan.networks.flatMap((one) => one.accessPorts)
        ])
    ];
}

/** The ports that carry every network tagged, and those that belong to one network. */
function portsByRole(plan: Ported) {
    const own = new Set(plan.networks.flatMap((one) => one.accessPorts));
    return { own, tagged: new Set(portsOf(plan).filter((port) => !own.has(port))) };
}

/**
 * Whether `plan` asks nothing new of the ports: what the router already took, it takes
 * again, each port doing what it did and on the same kind of carrier.
 */
export function keepsPorts(plan: Ported, applied: Ported): boolean {
    const before = portsByRole(applied);
    const now = portsByRole(plan);
    return (
        applied.networks.length > 0 &&
        plan.bridge === applied.bridge &&
        ridesOnPort(plan) === ridesOnPort(applied) &&
        [...now.tagged].every((port) => before.tagged.has(port)) &&
        [...now.own].every((port) => before.own.has(port))
    );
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
    // A membership switched off in the router joins nothing.
    const home = new Map(
        members
            .filter((one) => one.disabled !== "true")
            .map((one) => [one.interface ?? "", one.bridge ?? ""])
    );
    const access = plan.networks.flatMap((one) => one.accessPorts);
    const ports = portsOf(plan);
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

/** Whether the server's port is what keeps the plan's ports from being joined. */
export function serverPortApart(plan: Ported, members: readonly RosRecord[]): boolean {
    const apart = (one: Ported) => {
        const carrier = carrierOf(one, [], members);
        return "refusal" in carrier && carrier.refusal === "portsApart";
    };
    return apart(plan) && !apart({ ...plan, serverPort: null });
}
