/**
 * Every device a router knows of, in one list. Pure.
 *
 * Four things know about a device and none knows all of it: the DHCP server (its
 * host name, whether its address is fixed), the ARP table (which address answers),
 * the bridge's host table (which port it is behind) and, for Wi-Fi, the access
 * point holding it (network name, band, signal). They are joined on the MAC
 * address. What Polaris itself keeps - the name an operator gave, when it first
 * and last answered - comes in as `known`.
 *
 * A device is online when something saw it just now: an access point that is
 * itself online lists it, the bridge has it on a port, or its ARP entry is fresh.
 * A device only a lease or Polaris's memory knows is offline.
 */

import { z } from "zod";
import { normalizeMac } from "../networks";
import type { RosRecord } from "../routeros";
import { isHostOf } from "@/lib/vpn/networks";
import { isPrivateMac, vendorOf } from "./vendor";
import type { BandName } from "../inform/messages";
import type { ClientRules } from "./rules";

/** What Polaris keeps of one device between reads. */
export interface KnownClient {
    readonly name: string;
    readonly firstSeen: string;
    readonly lastSeen: string;
}

/** A client one of Polaris's own access points reports. */
export interface ApStation {
    readonly mac: string;
    readonly name: string;
    readonly ip: string | null;
    readonly ssid: string;
    readonly band: BandName | null;
    readonly signal: number | null;
    readonly bytes: number | null;
    readonly ap: { readonly mac: string; readonly name: string };
}

export interface ClientNetwork {
    readonly id: string;
    readonly name: string;
    readonly vlan: number | null;
    readonly cidr: string | null;
}

export type ClientPath =
    | { readonly kind: "wired"; readonly port: string; readonly vlan: number | null }
    | {
          readonly kind: "wifi";
          readonly ap: string;
          readonly apMac: string;
          readonly ssid: string;
          readonly band: BandName | null;
          readonly signal: number | null;
      };

export interface Client {
    /** The MAC address, uppercase with colons: the same as RouterOS prints it. */
    readonly mac: string;
    /** What the operator named it, or the device's own host name, or empty. */
    readonly name: string;
    readonly customName: string;
    readonly hostName: string;
    readonly vendor: string | null;
    /** A made-up address (a phone's privacy setting): there is no maker to find. */
    readonly privateMac: boolean;
    readonly ip: string | null;
    readonly network: ClientNetwork | null;
    /** Null when nothing says how it is connected: it is offline. */
    readonly path: ClientPath | null;
    readonly online: boolean;
    /** ISO time; the current time for an online device. */
    readonly lastSeen: string | null;
    readonly firstSeen: string | null;
    /** Everything it moved, when the access point or its cap's queue counts it; null otherwise. */
    readonly bytes: number | null;
    /** The router holds a fixed lease for it. */
    readonly fixed: boolean;
    /** Polaris has a rule on the router dropping everything it sends. */
    readonly blocked: boolean;
    /** Polaris has a queue on the router capping it, in megabits a second. */
    readonly limit: { readonly up: number; readonly down: number } | null;
}

export interface MergeInput {
    readonly leases: readonly RosRecord[];
    readonly arp: readonly RosRecord[];
    readonly hosts: readonly RosRecord[];
    readonly stations: readonly ApStation[];
    readonly networks: readonly ClientNetwork[];
    readonly known: Readonly<Record<string, KnownClient>>;
    /** The block rules and caps Polaris holds on the router. */
    readonly rules?: ClientRules;
    /** Milliseconds since the epoch. */
    readonly now: number;
}

const MAC_FORM = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;

/** A MAC as RouterOS prints it, or null for anything that is not one. */
export function macOf(value: string | undefined): string | null {
    if (value === undefined) return null;
    const mac = normalizeMac(value);
    return MAC_FORM.test(mac) ? mac : null;
}

const UNITS: Readonly<Record<string, number>> = {
    w: 604_800,
    d: 86_400,
    h: 3_600,
    m: 60,
    s: 1
};

/** A RouterOS duration (`1d2h3m4s`) in seconds, or null when it is not one. */
export function durationSeconds(value: string | undefined): number | null {
    if (!value || !/^(\d+[wdhms])+$/.test(value)) return null;
    let total = 0;
    for (const [, amount, unit] of value.matchAll(/(\d+)([wdhms])/g))
        total += Number(amount) * UNITS[unit!]!;
    return total;
}

const yes = (value: string | undefined) => value === "true" || value === "yes";

/** ARP states that mean the address answered a moment ago. */
const FRESH_ARP = new Set(["reachable", "delay", "probe"]);

interface Draft {
    mac: string;
    hostName: string;
    ip: string | null;
    arpInterface: string;
    fixed: boolean;
    leaseSeenAgo: number | null;
    host: { port: string; vlan: number | null } | null;
    station: ApStation | null;
    fresh: boolean;
}

function networkOf(draft: Draft, networks: readonly ClientNetwork[]): ClientNetwork | null {
    const ip = draft.ip;
    if (ip) {
        const found = networks.find((one) => one.cidr !== null && isHostOf(one.cidr, ip));
        if (found) return found;
    }
    // A network Polaris did not make: the interface the router saw it on names it.
    return draft.arpInterface
        ? { id: `if:${draft.arpInterface}`, name: draft.arpInterface, vlan: null, cidr: null }
        : null;
}

export function mergeClients(input: MergeInput): Client[] {
    const drafts = new Map<string, Draft>();
    const draftOf = (mac: string): Draft => {
        let found = drafts.get(mac);
        if (!found) {
            found = {
                mac,
                hostName: "",
                ip: null,
                arpInterface: "",
                fixed: false,
                leaseSeenAgo: null,
                host: null,
                station: null,
                fresh: false
            };
            drafts.set(mac, found);
        }
        return found;
    };

    for (const lease of input.leases) {
        const mac = macOf(lease["mac-address"]);
        if (!mac || yes(lease.disabled)) continue;
        const draft = draftOf(mac);
        draft.hostName = lease["host-name"] ?? draft.hostName;
        draft.ip = lease["active-address"] || lease.address || draft.ip;
        draft.fixed = draft.fixed || lease.dynamic === "false" || lease.dynamic === "no";
        const ago = durationSeconds(lease["last-seen"]);
        if (ago !== null) draft.leaseSeenAgo = ago;
    }
    for (const entry of input.arp) {
        const mac = macOf(entry["mac-address"]);
        if (!mac || yes(entry.disabled) || yes(entry.invalid)) continue;
        const draft = draftOf(mac);
        // The address that answers wins over the one a lease promised.
        draft.ip = entry.address || draft.ip;
        draft.arpInterface = entry.interface ?? draft.arpInterface;
        if (FRESH_ARP.has(entry.status ?? "")) draft.fresh = true;
    }
    for (const entry of input.hosts) {
        const mac = macOf(entry["mac-address"]);
        // The router's own ports are in the table, flagged local.
        if (!mac || yes(entry.local)) continue;
        const vlan = Number(entry.vid);
        draftOf(mac).host = {
            port: entry["on-interface"] ?? "",
            vlan: Number.isInteger(vlan) && vlan > 0 ? vlan : null
        };
    }
    for (const station of input.stations) {
        const mac = macOf(station.mac);
        if (!mac) continue;
        const draft = draftOf(mac);
        draft.station = station;
        draft.ip = station.ip ?? draft.ip;
    }
    for (const mac of Object.keys(input.known)) {
        const normal = macOf(mac);
        if (normal) draftOf(normal);
    }
    // A device only a rule names is still listed, so the rule can be taken off it.
    for (const mac of [...(input.rules?.blocked ?? []), ...(input.rules?.limits.keys() ?? [])])
        draftOf(mac);

    const nowIso = new Date(input.now).toISOString();
    return [...drafts.values()].map((draft) => {
        const known = input.known[draft.mac];
        const online = draft.station !== null || draft.host !== null || draft.fresh;
        const path: ClientPath | null = draft.station
            ? {
                  kind: "wifi",
                  ap: draft.station.ap.name,
                  apMac: draft.station.ap.mac,
                  ssid: draft.station.ssid,
                  band: draft.station.band,
                  signal: draft.station.signal
              }
            : draft.host
              ? { kind: "wired", port: draft.host.port, vlan: draft.host.vlan }
              : null;
        const leaseSeen =
            draft.leaseSeenAgo === null
                ? null
                : new Date(input.now - draft.leaseSeenAgo * 1000).toISOString();
        const limit = input.rules?.limits.get(draft.mac) ?? null;
        const customName = known?.name ?? "";
        const hostName = draft.hostName || draft.station?.name || "";
        return {
            mac: draft.mac,
            name: customName || hostName,
            customName,
            hostName,
            vendor: vendorOf(draft.mac),
            privateMac: isPrivateMac(draft.mac),
            ip: draft.ip,
            network: networkOf(draft, input.networks),
            path: online ? path : null,
            online,
            lastSeen: online ? nowIso : (known?.lastSeen ?? leaseSeen),
            firstSeen: known?.firstSeen ?? (online ? nowIso : leaseSeen),
            bytes: draft.station?.bytes ?? limit?.bytes ?? null,
            fixed: draft.fixed,
            blocked: input.rules?.blocked.has(draft.mac) ?? false,
            limit: limit ? { up: limit.up, down: limit.down } : null
        };
    });
}

/* ------------------------------------------------------------------ paging */

export const CLIENT_PAGE = { default: 50, max: 100 } as const;

export const clientQuerySchema = z.object({
    q: z.string().trim().max(64).default(""),
    network: z.string().trim().max(64).default(""),
    online: z.enum(["all", "online", "offline"]).default("all"),
    via: z.enum(["all", "wired", "wifi"]).default("all"),
    cursor: z.string().max(200).default(""),
    limit: z.coerce.number().int().min(1).max(CLIENT_PAGE.max).default(CLIENT_PAGE.default)
});
export type ClientQuery = z.infer<typeof clientQuerySchema>;

export interface ClientPage {
    readonly items: readonly Client[];
    /** Pass back as `cursor` for the next page; null on the last. */
    readonly next: string | null;
    /** Everything the filters match, over all pages. */
    readonly matching: number;
    /** Every device the router knows, before any filter. */
    readonly total: number;
    readonly online: number;
}

/** What a device is listed as: its name, else its maker, else its address. */
export function labelOf(client: Client): string {
    return client.name || client.vendor || client.mac;
}

function sortKey(client: Client): string {
    return `${labelOf(client).toLowerCase()}\u0000${client.mac}`;
}

function encodeCursor(key: string): string {
    return Buffer.from(key, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): string | null {
    if (cursor === "") return null;
    return Buffer.from(cursor, "base64url").toString("utf8");
}

/** The words a search is matched against, lowercase. */
function haystack(client: Client): string {
    const path = client.path;
    return [
        client.name,
        client.hostName,
        client.customName,
        client.vendor ?? "",
        client.mac.toLowerCase(),
        client.mac.replace(/:/g, "").toLowerCase(),
        client.ip ?? "",
        client.network?.name ?? "",
        path?.kind === "wifi" ? `${path.ssid} ${path.ap}` : (path?.port ?? "")
    ]
        .join("\u0000")
        .toLowerCase();
}

export function pageClients(all: readonly Client[], query: ClientQuery): ClientPage {
    const needle = query.q.toLowerCase();
    const matches = all.filter((client) => {
        if (query.online === "online" && !client.online) return false;
        if (query.online === "offline" && client.online) return false;
        if (query.via !== "all" && client.path?.kind !== query.via) return false;
        if (query.network !== "" && client.network?.id !== query.network) return false;
        return needle === "" || haystack(client).includes(needle);
    });
    const sorted = [...matches].sort((a, b) => {
        const left = sortKey(a);
        const right = sortKey(b);
        return left < right ? -1 : left > right ? 1 : 0;
    });
    const after = decodeCursor(query.cursor);
    const rest = after === null ? sorted : sorted.filter((client) => sortKey(client) > after);
    const items = rest.slice(0, query.limit);
    const last = items.at(-1);
    return {
        items,
        next: last && rest.length > items.length ? encodeCursor(sortKey(last)) : null,
        matching: matches.length,
        total: all.length,
        online: all.filter((client) => client.online).length
    };
}

/** The networks the filter offers: every one the devices are on, by name. */
export function networkChoices(all: readonly Client[]): ClientNetwork[] {
    const seen = new Map<string, ClientNetwork>();
    for (const client of all) if (client.network) seen.set(client.network.id, client.network);
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}
