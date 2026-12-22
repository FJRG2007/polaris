/**
 * Wi-Fi networks as a file: what an export writes and what an import makes of it.
 * Pure, so the dialog and its test read the same rules.
 *
 * A file holds how a network is joined and addressed, never its password, which is
 * asked for again on import. What belongs to the router it came from is left out:
 * its ports, the guest portal, Polaris's own address there. That it had a portal is
 * noted, so the import can say it is gone. The id is always new.
 */

import { z } from "zod";
import * as plans from "./networks";
import type { WifiNetwork } from "./wifi-rows";
import { firstHost, freeCidr } from "@/lib/vpn/networks";

const FORMAT = "polaris-wifi";
const VERSION = 1;
/** A file past this is not one of ours: thousands of networks fit well inside it. */
export const MAX_WIFI_FILE_BYTES = 8 * 1024 * 1024;

/** The settings of a network a file carries. */
const CARRIED = [
    "name",
    "vlan",
    "cidr",
    "gateway",
    "dhcp",
    "role",
    "internet",
    "wifi",
    "pool",
    "leaseMinutes",
    "dnsServers",
    "domain",
    "ntpServer",
    "reservations"
] as const satisfies readonly (keyof plans.RouterNetwork)[];

const fileSchema = z.object({
    format: z.literal(FORMAT),
    version: z.literal(VERSION),
    networks: z.array(z.record(z.string(), z.unknown())).min(1).max(plans.MAX_NETWORKS)
});

/** The file's text for these networks. */
export function wifiFileText(networks: readonly WifiNetwork[]): string {
    const carried = networks.map((network) => ({
        ...Object.fromEntries(CARRIED.map((field) => [field, network[field]])),
        ...(network.portal ? { hadPortal: true } : {})
    }));
    return `${JSON.stringify({ format: FORMAT, version: VERSION, networks: carried }, null, 2)}\n`;
}

/** `wifi-visitors.json`: a name every system takes, whatever the network is called. */
export function wifiFileName(networks: readonly WifiNetwork[], router: string): string {
    const subject = networks.length === 1 ? networks[0]!.wifi.ssid : router;
    const plain = subject
        .normalize("NFKD")
        .replace(/[^A-Za-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .toLowerCase();
    return `wifi-${plain || "networks"}.json`;
}

export type WifiFileProblem = "notOurs" | "newer" | "invalid";

export interface WifiFile {
    readonly networks: WifiNetwork[];
    /** The ids of those that had a guest portal, which a file does not carry. */
    readonly portals: ReadonlySet<string>;
}

/**
 * The networks a file holds, each checked against the same schema a network typed in
 * the dialog is. One bad network refuses the file: half an import is not what was asked.
 */
export function readWifiFile(
    text: string
): WifiFile | { problem: WifiFileProblem; name?: string } {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return { problem: "notOurs" };
    }
    const head = raw as { format?: unknown; version?: unknown } | null;
    if (typeof head !== "object" || head === null || head.format !== FORMAT)
        return { problem: "notOurs" };
    if (typeof head.version === "number" && head.version > VERSION) return { problem: "newer" };
    const file = fileSchema.safeParse(raw);
    if (!file.success) return { problem: "invalid" };
    const networks: WifiNetwork[] = [];
    const portals = new Set<string>();
    for (const one of file.data.networks) {
        const carried = Object.fromEntries(CARRIED.map((field) => [field, one[field]]));
        const parsed = plans.networkSchema.safeParse({
            ...carried,
            id: plans.newNetworkId(),
            accessPorts: []
        });
        if (!parsed.success || !parsed.data.wifi)
            return {
                problem: "invalid",
                ...(typeof one.name === "string" ? { name: one.name.slice(0, 32) } : {})
            };
        networks.push({ ...parsed.data, wifi: parsed.data.wifi });
        if (one.hadPortal === true) portals.add(parsed.data.id);
    }
    return { networks, portals };
}

export interface ImportedNetwork {
    readonly network: WifiNetwork;
    /** Its Wi-Fi name was taken here, so it comes under another. */
    readonly renamed: boolean;
    /** Its VLAN or subnet was taken here: it gets free ones, and its fixed addresses are dropped. */
    readonly moved: boolean;
    /** Its VLAN or subnet was taken here and there is no free one to give it: it cannot come in. */
    readonly noRoom: boolean;
    /**
     * Groups of access points it named that are not here: `some` of them, or `all`, which
     * leaves it on every access point.
     */
    readonly groupsLost: "some" | "all" | null;
}

/** `text`, or `text 2`, `text 3`... when it is taken; never longer than a Wi-Fi name can be. */
export function freeName(text: string, taken: ReadonlySet<string>): string {
    const encoder = new TextEncoder();
    const fit = (most: number) => {
        let kept = "";
        for (const character of text) {
            if (encoder.encode(kept + character).length > most) break;
            kept += character;
        }
        return kept.trimEnd();
    };
    let candidate = fit(32);
    for (let count = 2; taken.has(candidate); count += 1) {
        const suffix = ` ${count}`;
        candidate = `${fit(32 - suffix.length)}${suffix}`;
    }
    return candidate;
}

/** The names of the file's networks: a free one is kept, and only then are the rest given others. */
function fitNames(wanted: readonly string[], held: readonly string[]): string[] {
    const taken = new Set(held);
    const keeps = wanted.map((name) => {
        if (taken.has(name)) return false;
        taken.add(name);
        return true;
    });
    return wanted.map((name, index) => {
        if (keeps[index]) return name;
        const free = freeName(name, taken);
        taken.add(free);
        return free;
    });
}

/**
 * The file's networks fitted into this router's plan, clashing with nothing in it or
 * each other. Those that fit as they are take their place first, so one that has to
 * move never takes the place of another further down the file.
 *
 * `apGroups` are the groups of access points the controllers have; null while they are
 * not known, when every group is kept.
 */
export function fitNetworks(
    plan: plans.NetworkPlan,
    networks: readonly WifiNetwork[],
    apGroups: ReadonlySet<string> | null
): ImportedNetwork[] {
    const vlans = new Set(plan.networks.map((one) => one.vlan));
    const subnets = new plans.HeldSubnets();
    for (const one of plan.networks) subnets.add(one.cidr);
    const stays = networks.map((one) => {
        if (vlans.has(one.vlan) || subnets.overlaps(one.cidr)) return false;
        vlans.add(one.vlan);
        subnets.add(one.cidr);
        return true;
    });
    const names = fitNames(
        networks.map((one) => one.name),
        plan.networks.map((one) => one.name)
    );
    const ssids = fitNames(
        networks.map((one) => one.wifi.ssid),
        plan.networks.flatMap((one) => (one.wifi ? [one.wifi.ssid] : []))
    );
    let exhausted = false;
    const freePlace = () => {
        const vlan = exhausted ? null : plans.freeVlan(vlans);
        const cidr = vlan === null ? "" : freeCidr((one) => subnets.overlaps(one));
        if (vlan === null || cidr === "") {
            exhausted = true;
            return null;
        }
        vlans.add(vlan);
        subnets.add(cidr);
        return { vlan, cidr, gateway: firstHost(cidr), pool: null, reservations: [] };
    };
    return networks.map((source, index) => {
        const place = stays[index] ? null : freePlace();
        const named = source.wifi.apGroups;
        const here = apGroups ? named.filter((group) => apGroups.has(group)) : named;
        return {
            network: {
                ...source,
                ...place,
                name: names[index]!,
                wifi: { ...source.wifi, ssid: ssids[index]!, apGroups: here }
            },
            renamed: ssids[index] !== source.wifi.ssid,
            moved: place !== null,
            noRoom: !stays[index] && place === null,
            groupsLost: here.length === named.length ? null : here.length === 0 ? "all" : "some"
        };
    });
}
