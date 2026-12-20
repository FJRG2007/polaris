/**
 * What each port of a RouterOS router does under a plan, and which port names a
 * plan can hold. One answer for every screen that draws or picks a port, so a
 * port in use is never offered as free by one of them. Pure.
 */

import type { RosPort } from "./routeros";
import type { NetworkPlan } from "./networks";
import type { PortEntry, PortUse } from "../ports";

export type PortRole = PortUse;

export interface PortRoles {
    /** What each port does, by name; a port missing from it is free. */
    readonly roles: Readonly<Record<string, PortRole | undefined>>;
    /** The VLANs each port carries, by name. */
    readonly vlans: Readonly<Record<string, readonly number[] | undefined>>;
}

/**
 * A RouterOS interface name a plan accepts, a stack's `sw2/ether5` and
 * `1:ether5` included. No quote, space or comma: names go into comma-separated
 * lists and the router's own scripts.
 */
const PORT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.+/:-]{0,31}$/;

export function isRosPortName(name: string): boolean {
    return PORT_NAME.test(name);
}

type PortPlan = Pick<NetworkPlan, "trunkPorts" | "serverPort"> & {
    readonly networks: readonly Pick<
        NetworkPlan["networks"][number],
        "vlan" | "accessPorts" | "polarisReach"
    >[];
};

/** An internet line wins over a trunk, and a trunk over a dedicated port. */
export function portRoles(plan: PortPlan | null, lines: readonly string[]): PortRoles {
    const roles: Record<string, PortRole> = {};
    const vlans: Record<string, readonly number[]> = {};
    const networks = plan?.networks ?? [];
    for (const one of networks)
        for (const name of one.accessPorts) {
            roles[name] = "lan";
            vlans[name] = [...(vlans[name] ?? []), one.vlan];
        }
    if (plan?.serverPort) {
        roles[plan.serverPort] = "trunk";
        vlans[plan.serverPort] = networks.filter((one) => one.polarisReach).map((one) => one.vlan);
    }
    const every = networks.map((one) => one.vlan);
    for (const name of plan?.trunkPorts ?? []) {
        roles[name] = "trunk";
        vlans[name] = every;
    }
    for (const name of lines) if (name) roles[name] = "wan";
    return { roles, vlans };
}

/** A router's ports as the entries a search, a filter and a picker work on. */
export function rosPortEntries(
    ports: readonly RosPort[],
    { roles, vlans }: PortRoles,
    labelOf: (role: PortRole) => string
): PortEntry[] {
    return ports.map((port) => {
        const role = roles[port.name] ?? null;
        return {
            name: port.name,
            up: port.disabled ? false : port.running,
            disabled: port.disabled,
            comment: port.comment,
            cage: port.cage,
            use: role,
            useLabel: role && labelOf(role),
            vlans: vlans[port.name] ?? []
        };
    });
}

/**
 * The ports a network can still take as its own, with what each already does: not
 * disabled, not a trunk port, a name the plan can hold, and in use by no network
 * but the one being edited. Shared by the networks panel and the network page.
 */
export function dedicatedPortEntries(
    ports: readonly RosPort[],
    plan: Pick<NetworkPlan, "trunkPorts" | "serverPort" | "networks"> | null,
    editingId: string | undefined,
    lines: readonly string[],
    labelOf: (role: PortRole) => string
): PortEntry[] {
    const trunk = new Set(plan?.trunkPorts ?? []);
    const others = (plan?.networks ?? []).filter((one) => one.id !== editingId);
    return rosPortEntries(
        ports.filter((port) => !port.disabled && !trunk.has(port.name) && isRosPortName(port.name)),
        portRoles({ trunkPorts: [], serverPort: plan?.serverPort ?? null, networks: others }, lines),
        labelOf
    );
}
