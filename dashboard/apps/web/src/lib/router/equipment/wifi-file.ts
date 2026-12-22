/**
 * Wi-Fi networks as a file: what an export writes and what an import makes of it.
 * Pure, so the dialog and its test read the same rules.
 *
 * A file holds how a network is joined and addressed, never its password, which is
 * asked for again on import. What belongs to the router it came from is left out:
 * its ports, the guest portal, Polaris's own address there. The id is always new.
 */

import { z } from "zod";
import * as plans from "./networks";
import type { WifiNetwork } from "./wifi-rows";
import { cidrsOverlap } from "@/lib/vpn/networks";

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
    const carried = networks.map((network) =>
        Object.fromEntries(CARRIED.map((field) => [field, network[field]]))
    );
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

/**
 * The networks a file holds, each checked against the same schema a network typed in
 * the dialog is. One bad network refuses the file: half an import is not what was asked.
 */
export function readWifiFile(
    text: string
): { networks: WifiNetwork[] } | { problem: WifiFileProblem; name?: string } {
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
    }
    return { networks };
}

export interface ImportedNetwork {
    readonly network: WifiNetwork;
    /** Its Wi-Fi name was taken here, so it comes under another. */
    readonly renamed: boolean;
    /** Its VLAN or subnet was taken here: it gets free ones, and its fixed addresses are dropped. */
    readonly moved: boolean;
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

/** The file's networks fitted into this router's plan, clashing with nothing in it or each other. */
export function fitNetworks(
    plan: plans.NetworkPlan,
    networks: readonly WifiNetwork[]
): ImportedNetwork[] {
    const groups = new Set(plan.networks.flatMap((one) => one.wifi?.apGroups ?? []));
    const out: ImportedNetwork[] = [];
    const held: plans.RouterNetwork[] = [...plan.networks];
    for (const source of networks) {
        const names = new Set(held.map((one) => one.name));
        const ssids = new Set(held.flatMap((one) => (one.wifi ? [one.wifi.ssid] : [])));
        const clash = held.some(
            (one) => one.vlan === source.vlan || cidrsOverlap(one.cidr, source.cidr)
        );
        const ssid = freeName(source.wifi.ssid, ssids);
        const place = clash ? plans.blankNetwork({ networks: held }, true) : source;
        const network: WifiNetwork = {
            ...source,
            name: freeName(source.name, names),
            vlan: place.vlan,
            cidr: place.cidr,
            gateway: place.gateway,
            pool: clash ? null : source.pool,
            reservations: clash ? [] : source.reservations,
            // Groups of access points are the controller's own: kept only where they exist.
            wifi: {
                ...source.wifi,
                ssid,
                apGroups: source.wifi.apGroups.filter((group) => groups.has(group))
            }
        };
        held.push(network);
        out.push({ network, renamed: ssid !== source.wifi.ssid, moved: clash });
    }
    return out;
}
