/**
 * What the Router landing shows for each piece of equipment: the router's state
 * with its internet lines and which one carries traffic, its networks with the
 * devices on each, the access points, and what deserves a look. Pure: the readings
 * go in, the card comes out, so every state a card can be in is asserted in tests.
 */

import type { WanPlan } from "./equipment/wan";
import type { ApState } from "./equipment/unifi";
import type { PortalMode } from "./portal/schema";
import type { NetworkPlan } from "./equipment/networks";
import type { EquipmentStatus } from "./equipment/service";

/** The most rows one card lists; the page each row opens has the rest. */
export const OVERVIEW_ROWS = 12;

export type LineState = "active" | "standby" | "down";

export interface OverviewLine {
    readonly name: string;
    readonly interface: string;
    readonly address: string | null;
    readonly state: LineState;
}

export interface OverviewNetwork {
    readonly id: string;
    readonly name: string;
    readonly vlan: number;
    readonly ssid: string | null;
    /** Devices online now on it; null when the router's device list could not be read. */
    readonly clients: number | null;
    /** The captive portal's mode, or null when the network has none. */
    readonly portal: PortalMode | null;
}

export interface OverviewAccessPoint {
    readonly mac: string;
    readonly name: string;
    readonly model: string;
    readonly state: ApState;
    readonly clients: number | null;
}

/** A thing that needs a look, as a code the screen words, with what it names. */
export type OverviewAlert =
    | { readonly code: "noInternet" }
    | { readonly code: "lineDown"; readonly name: string }
    | { readonly code: "apOffline"; readonly name: string }
    | { readonly code: "wifiStuck"; readonly name: string };

type RosOf = Extract<EquipmentStatus, { kind: "routeros" }>["status"];
type UnifiOf = Extract<EquipmentStatus, { kind: "unifi" }>["status"];

export interface RouterCard {
    readonly kind: "router";
    readonly board: string;
    readonly version: string;
    readonly uptime: string;
    /** `failover` or `balance` when Polaris manages the lines, null otherwise. */
    readonly mode: WanPlan["mode"] | null;
    readonly lines: readonly OverviewLine[];
    readonly linesTotal: number;
    readonly networks: readonly OverviewNetwork[];
    readonly networksTotal: number;
    readonly clients: number | null;
    readonly alerts: readonly OverviewAlert[];
}

export interface ControllerCard {
    readonly kind: "controller";
    readonly accessPoints: readonly OverviewAccessPoint[];
    readonly accessPointsTotal: number;
    readonly online: number;
    readonly clients: number;
    readonly wifiNetworks: number;
    readonly alerts: readonly OverviewAlert[];
}

export type EquipmentCard = RouterCard | ControllerCard;

/** Devices online per network id. */
export function clientsByNetwork(
    clients: readonly {
        readonly online: boolean;
        readonly network: { readonly id: string } | null;
    }[]
): Map<string, number> {
    const counts = new Map<string, number>();
    for (const client of clients) {
        if (!client.online || !client.network) continue;
        counts.set(client.network.id, (counts.get(client.network.id) ?? 0) + 1);
    }
    return counts;
}

/** The lines, in the order they are tried, each carrying traffic, waiting, or down. */
function linesOf(status: RosOf, wan: WanPlan | null): OverviewLine[] {
    const named = new Map((wan?.lines ?? []).map((line) => [line.interface, line.name]));
    const planned = wan?.lines.map((line) => line.interface) ?? [];
    // Lines the router has that the plan does not manage follow the plan's, so a router
    // set up elsewhere still lists what it has.
    const order = [
        ...planned,
        ...status.wans.map((one) => one.interface).filter((name) => !planned.includes(name))
    ];
    return order.flatMap((name) => {
        const live = status.wans.find((one) => one.interface === name);
        if (!live) return [];
        const state: LineState = live.active
            ? "active"
            : live.unreachable || live.status.startsWith("searching")
              ? "down"
              : "standby";
        return [{ name: named.get(name) ?? name, interface: name, address: live.address, state }];
    });
}

/** The router's card: its status read, with the plans Polaris keeps for it. */
export function routerCard(input: {
    readonly status: RosOf;
    readonly networks: NetworkPlan | null;
    readonly wan: WanPlan | null;
    /** Devices online per network id, or null when they could not be read. */
    readonly counts: ReadonlyMap<string, number> | null;
    readonly wifiStuck?: readonly string[];
}): RouterCard {
    const { status } = input;
    const lines = linesOf(status, input.wan);
    const networks: OverviewNetwork[] = (input.networks?.networks ?? []).map((network) => ({
        id: network.id,
        name: network.name,
        vlan: network.vlan,
        ssid: network.wifi?.ssid ?? null,
        clients: input.counts ? (input.counts.get(network.id) ?? 0) : null,
        portal: network.portal?.mode ?? null
    }));
    const alerts: OverviewAlert[] = [];
    if (lines.length > 0 && !lines.some((line) => line.state === "active"))
        alerts.push({ code: "noInternet" });
    // A line that is only waiting is fine; one the router marks unusable is not.
    for (const line of lines)
        if (line.state === "down") alerts.push({ code: "lineDown", name: line.name });
    for (const name of input.wifiStuck ?? []) alerts.push({ code: "wifiStuck", name });
    return {
        kind: "router",
        board: status.board,
        version: status.version,
        uptime: status.uptime,
        mode: input.wan?.mode ?? null,
        lines: lines.slice(0, OVERVIEW_ROWS),
        linesTotal: lines.length,
        networks: networks.slice(0, OVERVIEW_ROWS),
        networksTotal: networks.length,
        clients: input.counts ? [...input.counts.values()].reduce((sum, n) => sum + n, 0) : null,
        alerts
    };
}

/** The controller's card: its access points, and which are not answering. */
export function controllerCard(status: UnifiOf): ControllerCard {
    const aps = status.devices.map((device) => ({
        mac: device.mac,
        name: device.name || device.model,
        model: device.model,
        state: device.state,
        clients: device.clients
    }));
    return {
        kind: "controller",
        accessPoints: aps.slice(0, OVERVIEW_ROWS),
        accessPointsTotal: status.devices.length,
        online: aps.filter((one) => one.state === "connected").length,
        clients: aps.reduce((sum, one) => sum + (one.clients ?? 0), 0),
        wifiNetworks: status.totals.wlans,
        alerts: aps
            .filter((one) => one.state === "offline")
            .map((one) => ({ code: "apOffline" as const, name: one.name }))
    };
}

/** What needs a look across the cards. */
export function alertCount(cards: readonly (EquipmentCard | null)[]): number {
    return cards.reduce((sum, card) => sum + (card?.alerts.length ?? 0), 0);
}
