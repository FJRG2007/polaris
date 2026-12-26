/**
 * Loop protection for a router whose bridge runs no spanning tree. With RSTP on
 * (RouterOS's default) loops are already blocked and nothing is written. Without
 * it, RouterOS's loop protect is turned on for access ports only: never a line's
 * port, a port to an access point or switch, or the server's, so a false alarm
 * cannot cut an uplink. Turning it on does not take a port down.
 *
 * Pure. https://help.mikrotik.com/docs/spaces/ROS/pages/128221186/Loop+Protect
 */

import type { RosRecord } from "./routeros";
import type { DesiredState } from "./reconcile";

const on = (value: string | undefined) => value === "true" || value === "yes";

export function loopGuardPorts(
    bridges: readonly RosRecord[],
    members: readonly RosRecord[],
    ethernets: readonly RosRecord[],
    keep: ReadonlySet<string>
): string[] {
    const bare = new Set(
        bridges.filter((one) => one["protocol-mode"] === "none").map((one) => one.name ?? "")
    );
    const access = new Set(
        members
            .filter((one) => bare.has(one.bridge ?? "") && !on(one.disabled))
            .map((one) => one.interface ?? "")
    );
    return ethernets
        .filter(
            (one) =>
                access.has(one.name ?? "") &&
                !keep.has(one.name ?? "") &&
                one["loop-protect"] !== "on"
        )
        .map((one) => one.name!);
}

export function loopGuardState(ports: readonly string[]): DesiredState {
    return {
        menus: [],
        owned: [],
        foreign: ports.map((port) => ({
            menu: "/interface/ethernet",
            by: "name",
            value: port,
            fields: { "loop-protect": "on" }
        })),
        ordered: [],
        writable: {}
    };
}
