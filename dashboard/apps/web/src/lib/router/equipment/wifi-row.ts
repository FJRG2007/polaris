/**
 * The Wi-Fi table's row: which items its menu offers for a network in a given state,
 * the plan each change comes to, and what deleting one stops. Pure, so the table and
 * its test read the same rules.
 */

import {
    blankNetwork,
    needsWifiPassword,
    withNetwork,
    type NetworkPlan,
    type RouterNetwork,
    type WifiHours
} from "./networks";
import type { WifiNetwork } from "./wifi-rows";

export type RowItemId =
    | "share"
    | "password"
    | "edit"
    | "open"
    | "guests"
    | "pause"
    | "resume"
    | "schedule"
    | "duplicate"
    | "devices"
    | "disconnect"
    | "changePassword"
    | "delete";

/** Why an item is offered but cannot be used now; the table says it in words. */
export type RowReason = "noPassword" | "full" | "off" | "places" | "busy";

export interface RowItem {
    readonly id: RowItemId;
    readonly state: "enabled" | "disabled";
    readonly reason?: RowReason;
}

export interface RowContext {
    /** Polaris keeps this network's Wi-Fi password. */
    readonly kept: boolean;
    /** A change is being applied: another would queue behind it. */
    readonly busy: boolean;
    /** The router has the most networks it can take. */
    readonly full: boolean;
}

/**
 * The menu of one row, in the order shown. An item that cannot apply to this network
 * at all (codes of a network with no portal, a password for an open one) is left out;
 * one that could be used but is not now stays, disabled, with its reason.
 */
export function wifiRowMenu(network: WifiNetwork, context: RowContext): RowItem[] {
    const { wifi } = network;
    const open = !needsWifiPassword(wifi);
    const items: RowItem[] = [];
    const add = (id: RowItemId, reason?: RowReason) =>
        items.push(reason ? { id, state: "disabled", reason } : { id, state: "enabled" });
    // Every change applies the whole plan, which needs each password to be known.
    const change = (): RowReason | undefined =>
        context.busy ? "busy" : !open && !context.kept ? "noPassword" : undefined;
    if (!open) {
        add("share", context.kept ? undefined : "noPassword");
        add("password", context.kept ? undefined : "noPassword");
    }
    add("edit");
    add("open");
    if (network.portal) add("guests");
    add(wifi.enabled ? "pause" : "resume", change());
    add("schedule", change());
    add("duplicate", context.full ? "full" : undefined);
    add("devices");
    add("disconnect", !wifi.enabled ? "off" : context.busy ? "busy" : undefined);
    if (!open) add("changePassword", context.busy ? "busy" : undefined);
    add("delete", network.homeAutomation ? "places" : context.busy ? "busy" : undefined);
    return items;
}

/** What the switch of a row may do. */
export function switchState(
    network: WifiNetwork,
    context: Pick<RowContext, "kept" | "busy">
): { disabled: boolean; reason: RowReason | null } {
    const reason = context.busy
        ? "busy"
        : needsWifiPassword(network.wifi) && !context.kept
          ? "noPassword"
          : null;
    return { disabled: reason !== null, reason };
}

export function withWifiEnabled(plan: NetworkPlan, id: string, enabled: boolean): NetworkPlan {
    const network = plan.networks.find((one) => one.id === id);
    if (!network?.wifi || network.wifi.enabled === enabled) return plan;
    return withNetwork(plan, { ...network, wifi: { ...network.wifi, enabled } });
}

export function withWifiHours(plan: NetworkPlan, id: string, hours: WifiHours | null): NetworkPlan {
    const network = plan.networks.find((one) => one.id === id);
    if (!network?.wifi) return plan;
    return withNetwork(plan, { ...network, wifi: { ...network.wifi, hours } });
}

export function withoutNetwork(plan: NetworkPlan, id: string): NetworkPlan {
    return { ...plan, networks: plan.networks.filter((one) => one.id !== id) };
}

/**
 * A copy to edit before it is added: its own id, VLAN and subnet, the same way of
 * joining it under a name that does not clash. What cannot be shared (the ports,
 * the portal, the reservations) and the password, which Polaris never copies, start
 * empty, so the copy asks for its own.
 */
export function duplicateNetwork(plan: NetworkPlan, source: WifiNetwork): RouterNetwork {
    const fresh = blankNetwork(plan, true);
    const taken = new Set(plan.networks.flatMap((one) => [one.name, one.wifi?.ssid ?? one.name]));
    const named = (text: string) => {
        let candidate = text.slice(0, 32);
        for (let count = 2; taken.has(candidate); count += 1) {
            const suffix = ` ${count}`;
            candidate = `${text.slice(0, 32 - suffix.length)}${suffix}`;
        }
        return candidate;
    };
    const hours = source.wifi.hours;
    return {
        ...fresh,
        name: named(source.name),
        role: source.role,
        internet: source.internet,
        dhcp: source.dhcp,
        leaseMinutes: source.leaseMinutes,
        dnsServers: [...source.dnsServers],
        domain: source.domain,
        ntpServer: source.ntpServer,
        wifi: {
            ...source.wifi,
            ssid: named(source.wifi.ssid),
            bands: [...source.wifi.bands],
            apGroups: [...source.wifi.apGroups],
            enabled: true,
            hours: hours ? { ...hours, days: [...hours.days] } : null
        }
    };
}

/** What deleting a network stops, for the confirmation to name. */
export type DeleteEffect =
    | { kind: "wifi"; ssid: string }
    | { kind: "network"; vlan: number; cidr: string }
    | { kind: "dhcp" }
    | { kind: "reservations"; count: number }
    | { kind: "portal" }
    | { kind: "ports"; count: number }
    | { kind: "leg" };

export function deleteEffects(network: WifiNetwork): DeleteEffect[] {
    const out: DeleteEffect[] = [
        { kind: "wifi", ssid: network.wifi.ssid },
        { kind: "network", vlan: network.vlan, cidr: network.cidr }
    ];
    if (network.dhcp) out.push({ kind: "dhcp" });
    if (network.reservations.length > 0)
        out.push({ kind: "reservations", count: network.reservations.length });
    if (network.portal) out.push({ kind: "portal" });
    if (network.accessPorts.length > 0)
        out.push({ kind: "ports", count: network.accessPorts.length });
    if (network.polarisReach) out.push({ kind: "leg" });
    return out;
}

/**
 * Shows `next` at once, runs the change, and takes the preview away whatever came
 * of it: applied, the saved plan the caller holds is the new one; refused or failed,
 * the row goes back to what it was. Returns whether it was applied.
 */
export async function optimistically(
    show: (preview: NetworkPlan | null) => void,
    next: NetworkPlan,
    run: () => Promise<boolean>
): Promise<boolean> {
    show(next);
    try {
        return await run();
    } catch {
        return false;
    } finally {
        show(null);
    }
}
