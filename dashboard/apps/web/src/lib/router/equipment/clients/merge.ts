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
import { wanPortsOf, type RosRecord } from "../routeros";
import { isHostOf } from "@/lib/vpn/networks";
import { isPrivateMac, vendorOf } from "./vendor";
import type { BandName } from "../inform/messages";
import type { ClientRules, Restriction } from "./rules";
import { labelOf } from "./label";
import { durationSeconds } from "../firewall-time";
import { guessDevice, type DeviceGuess } from "./device-kind";

/** What Polaris keeps of one device between reads. */
export interface KnownClient {
    readonly name: string;
    readonly firstSeen: string;
    readonly lastSeen: string;
    /** Last seen only on a port facing the provider: still hidden once it leaves the ARP table. */
    readonly line?: boolean;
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
    /** The router's own network on a bridge no plan network describes: named for people, not by its interface. */
    readonly native?: boolean;
}

export type ClientPath =
    | { readonly kind: "wired"; readonly port: string; readonly vlan: number | null }
    /** Answering on a router interface that no port or Wi-Fi table places it behind. */
    | { readonly kind: "seen"; readonly interface: string }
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
    /** Every address the router has seen for it (lease and ARP), the current one first. */
    readonly ips: readonly string[];
    /** Its IPv6 addresses that reach past the link, as the router's neighbors name them. */
    readonly ip6: readonly string[];
    /** The router interface its address was learned on (a bridge, a VLAN). */
    readonly interface: string | null;
    /** Only seen on a port facing the provider: the router's internet side, not one of its clients. */
    readonly line: boolean;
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
    /** Sent away for a while: when it is let back in, as an ISO time. Null when it is not. */
    readonly timeoutUntil: string | null;
    /** Polaris has a queue on the router capping it, in megabits a second. */
    readonly limit: { readonly up: number; readonly down: number } | null;
    /** What Polaris restricts it to (internet, destinations, hours), read back from the router. */
    readonly restriction: Restriction | null;
    /** The named policy it was given, when one was. */
    readonly policy: ClientPolicy | null;
    /** What it probably is, and how that was worked out. */
    readonly device: DeviceGuess;
    /** What an installed app knows it as, when one does (`app-devices.ts`). */
    readonly listed?: ClientListing;
    /** The DHCP vendor class it announced; empty when the router does not say. */
    readonly classId: string;
    /** Its DHCP lease, as the router holds it; null when it has none. */
    readonly lease: ClientLease | null;
    /** It is the machine asking: the address the request came from is its own. */
    readonly self: boolean;
}

export const LISTED_TYPES = [
    "camera",
    "plug",
    "light",
    "lock",
    "tv",
    "climate",
    "sensor",
    "appliance",
    "speaker",
    "device"
] as const;
export type ListedType = (typeof LISTED_TYPES)[number];

export interface ClientListing {
    /** The app that knows it, by the name a reader sees. */
    readonly app: string;
    readonly name: string;
    /** What it is there, finer than the router's kinds; null for a hub holding several things. */
    readonly type: ListedType | null;
    /** The page of the thing in that app. */
    readonly href: string;
}

export interface ClientPolicy {
    readonly id: string;
    readonly name: string;
}

export interface ClientLease {
    readonly server: string;
    readonly status: string;
    /** Seconds until it lapses, or null for a lease that does not. */
    readonly expiresIn: number | null;
    readonly comment: string;
}

export interface MergeInput {
    readonly leases: readonly RosRecord[];
    readonly arp: readonly RosRecord[];
    readonly hosts: readonly RosRecord[];
    /** The router's IPv6 neighbors; absent on a router without IPv6. */
    readonly neighbors?: readonly RosRecord[];
    readonly stations: readonly ApStation[];
    readonly networks: readonly ClientNetwork[];
    readonly known: Readonly<Record<string, KnownClient>>;
    /** The block rules and caps Polaris holds on the router. */
    readonly rules?: ClientRules;
    /** MAC -> when a device sent away for a while is let back in, as an ISO time. */
    readonly timeouts?: Readonly<Record<string, string>>;
    /** MAC -> the policy a device was given. */
    readonly policies?: Readonly<Record<string, ClientPolicy>>;
    /** Ports facing the provider (lines, the WAN list, DHCP clients): what is behind them is not a client. */
    readonly outside?: readonly string[];
    /** Names of the router's bridges: a network learned on one is the router's own. */
    readonly bridges?: readonly string[];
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

/** An IPv6 address that reaches past the link: link-local and multicast never do. */
const GLOBAL_V6 = /^(?!fe80:|ff)[0-9a-f]*:[0-9a-f:]+$/;

/**
 * One address in the form two sources can be compared in: no zone, an IPv4 address
 * carried in IPv6 as plain IPv4, and IPv6 lowercase and compressed.
 */
export function plainIp(value: string): string {
    const text = value.trim().toLowerCase().replace(/%.*$/, "");
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (mapped) return mapped[1]!;
    if (!text.includes(":")) return text;
    try {
        return new URL(`http://[${text}]`).hostname.slice(1, -1);
    } catch {
        return text;
    }
}

/** Whether `address` is one of the device's own, over IPv4 or IPv6. */
export function holdsAddress(
    client: Pick<Client, "ip" | "ips" | "ip6">,
    address: string | null | undefined
): boolean {
    if (!address) return false;
    const wanted = plainIp(address);
    return [client.ip, ...client.ips, ...client.ip6].some(
        (one) => one !== null && plainIp(one) === wanted
    );
}

const yes = (value: string | undefined) => value === "true" || value === "yes";

/** ARP states that mean the address answered a moment ago. */
const FRESH_ARP = new Set(["reachable", "delay", "probe"]);

interface Draft {
    mac: string;
    hostName: string;
    ip: string | null;
    ips: Set<string>;
    ip6: Set<string>;
    classId: string;
    lease: ClientLease | null;
    arpInterface: string;
    fixed: boolean;
    leaseSeenAgo: number | null;
    host: { port: string; vlan: number | null } | null;
    station: ApStation | null;
    fresh: boolean;
}

function networkOf(
    draft: Draft,
    networks: readonly ClientNetwork[],
    bridges: ReadonlySet<string>
): ClientNetwork | null {
    const ip = draft.ip;
    if (ip) {
        const found = networks.find((one) => one.cidr !== null && isHostOf(one.cidr, ip));
        if (found) return found;
    }
    // A network Polaris did not make: the interface the router saw it on names it.
    return draft.arpInterface
        ? {
              id: `if:${draft.arpInterface}`,
              name: draft.arpInterface,
              vlan: null,
              cidr: null,
              ...(bridges.has(draft.arpInterface) ? { native: true } : {})
          }
        : null;
}

/** The host name's own hint first; what the operator called it only when that says nothing. */
function identify(vendor: string | null, hostName: string, customName: string, classId: string) {
    const own = guessDevice({ vendor, hostName, classId });
    if (own.kind !== "unknown" || customName === "") return own;
    const named = guessDevice({ vendor, hostName: customName, classId });
    return named.kind === "unknown" ? own : named;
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
                ips: new Set(),
                ip6: new Set(),
                classId: "",
                lease: null,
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
        for (const address of [lease["active-address"], lease.address])
            if (address) draft.ips.add(address);
        draft.classId = lease["class-id"] ?? draft.classId;
        draft.lease = {
            server: lease.server ?? "",
            status: lease.status ?? "",
            expiresIn: durationSeconds(lease["expires-after"]),
            comment: lease.comment ?? ""
        };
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
        if (entry.address) draft.ips.add(entry.address);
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
        if (station.ip) draft.ips.add(station.ip);
    }
    for (const mac of Object.keys(input.known)) {
        const normal = macOf(mac);
        if (normal) draftOf(normal);
    }
    // A device only a rule names is still listed, so the rule can be taken off it.
    for (const mac of [
        ...(input.rules?.blocked ?? []),
        ...Object.keys(input.timeouts ?? {}),
        ...(input.rules?.limits.keys() ?? []),
        ...(input.rules?.restrictions.keys() ?? [])
    ])
        draftOf(mac);
    for (const entry of input.neighbors ?? []) {
        const mac = macOf(entry["mac-address"]);
        const address = plainIp(entry.address ?? "");
        if (mac && entry.status !== "failed" && GLOBAL_V6.test(address))
            drafts.get(mac)?.ip6.add(address);
    }

    const nowIso = new Date(input.now).toISOString();
    const outside = new Set(input.outside ?? []);
    const bridges = new Set(input.bridges ?? []);
    return [...drafts.values()].map((draft) => {
        const known = input.known[draft.mac];
        const online = draft.station !== null || draft.host !== null || draft.fresh;
        // Learned only on a port facing the provider: the ISP's own router and what it hands out.
        const line =
            draft.station === null &&
            draft.host === null &&
            (draft.arpInterface ? outside.has(draft.arpInterface) : known?.line === true);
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
              : // Answering on an interface but in no host table: say where, never "not connected".
                draft.fresh && draft.arpInterface
                ? { kind: "seen", interface: draft.arpInterface }
                : null;
        const leaseSeen =
            draft.leaseSeenAgo === null
                ? null
                : new Date(input.now - draft.leaseSeenAgo * 1000).toISOString();
        const limit = input.rules?.limits.get(draft.mac) ?? null;
        const customName = known?.name ?? "";
        const hostName = draft.hostName || draft.station?.name || "";
        const vendor = vendorOf(draft.mac);
        const ips = [...draft.ips].sort((a, b) => Number(b === draft.ip) - Number(a === draft.ip));
        return {
            mac: draft.mac,
            name: customName || hostName,
            customName,
            hostName,
            vendor,
            privateMac: isPrivateMac(draft.mac),
            ip: draft.ip,
            ips,
            ip6: [...draft.ip6].sort(),
            interface: draft.arpInterface || null,
            line,
            network: networkOf(draft, input.networks, bridges),
            path: online ? path : null,
            online,
            lastSeen: online ? nowIso : (known?.lastSeen ?? leaseSeen),
            firstSeen: known?.firstSeen ?? (online ? nowIso : leaseSeen),
            bytes: draft.station?.bytes ?? limit?.bytes ?? null,
            fixed: draft.fixed,
            blocked: input.rules?.blocked.has(draft.mac) ?? false,
            timeoutUntil: input.timeouts?.[draft.mac] ?? null,
            limit: limit ? { up: limit.up, down: limit.down } : null,
            restriction: input.rules?.restrictions.get(draft.mac) ?? null,
            policy: input.policies?.[draft.mac] ?? null,
            device: identify(vendor, hostName, customName, draft.classId),
            classId: draft.classId,
            lease: draft.lease,
            self: false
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
    /** Also list what is only seen on the router's internet side. */
    internet: z
        .enum(["true", "false"])
        .default("false")
        .transform((value) => value === "true"),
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

export { labelOf };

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
        client.ips.join(" "),
        client.network?.name ?? "",
        client.device.model ?? "",
        client.listed?.type ?? "",
        client.listed?.name ?? "",
        client.device.kind === "unknown" ? "" : client.device.kind,
        client.policy?.name ?? "",
        path?.kind === "wifi"
            ? `${path.ssid} ${path.ap}`
            : path?.kind === "wired"
              ? path.port
              : (path?.interface ?? "")
    ]
        .join("\u0000")
        .toLowerCase();
}

interface Indexed {
    /** Sorted by label, then address: the order every page is cut from. */
    readonly sorted: readonly Client[];
    readonly keys: readonly string[];
    readonly words: readonly string[];
}

const indexes = new WeakMap<readonly Client[], Indexed>();

/** The sort and the search text, made once per read of the router rather than once per page. */
function indexOf(all: readonly Client[]): Indexed {
    const held = indexes.get(all);
    if (held) return held;
    const sorted = all
        .map((client) => ({ client, key: sortKey(client) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const made: Indexed = {
        sorted: sorted.map((one) => one.client),
        keys: sorted.map((one) => one.key),
        words: sorted.map((one) => haystack(one.client))
    };
    indexes.set(all, made);
    return made;
}

/** Whether the filters and the search keep a device. */
function matches(client: Client, query: ClientQuery, needle: string, words: string): boolean {
    if (client.line && !query.internet) return false;
    if (query.online === "online" && !client.online) return false;
    if (query.online === "offline" && client.online) return false;
    if (query.via !== "all" && client.path?.kind !== query.via) return false;
    if (query.network !== "" && client.network?.id !== query.network) return false;
    return needle === "" || words.includes(needle);
}

/** Everything the filters match, over all pages, in list order. */
export function matchingClients(all: readonly Client[], query: ClientQuery): Client[] {
    const { sorted, words } = indexOf(all);
    const needle = query.q.toLowerCase();
    return sorted.filter((client, index) => matches(client, query, needle, words[index]!));
}

export function pageClients(
    all: readonly Client[],
    query: ClientQuery,
    selfIp: string | null = null
): ClientPage {
    const { sorted, keys, words } = indexOf(all);
    const needle = query.q.toLowerCase();
    const after = decodeCursor(query.cursor);
    const items: Client[] = [];
    let matching = 0;
    let more = false;
    let counted = 0;
    let onlineCount = 0;
    for (let index = 0; index < sorted.length; index += 1) {
        const client = sorted[index]!;
        if (client.line && !query.internet) continue;
        counted += 1;
        if (client.online) onlineCount += 1;
        if (!matches(client, query, needle, words[index]!)) continue;
        matching += 1;
        if (after !== null && keys[index]! <= after) continue;
        if (items.length < query.limit) items.push(client);
        else more = true;
    }
    const last = items.at(-1);
    return {
        items:
            selfIp === null
                ? items
                : items.map((one) => (holdsAddress(one, selfIp) ? { ...one, self: true } : one)),
        next: last && more ? encodeCursor(sortKey(last)) : null,
        matching,
        total: counted,
        online: onlineCount
    };
}

/** The networks the filter offers: every one the devices are on, by name. */
export function networkChoices(all: readonly Client[]): ClientNetwork[] {
    const seen = new Map<string, ClientNetwork>();
    for (const client of all)
        if (client.network && !client.line) seen.set(client.network.id, client.network);
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Ports facing the provider, from what the router says about them. Pure. */
export function outsidePorts(input: {
    readonly lines: readonly string[];
    readonly members: readonly RosRecord[];
    readonly dhcpClients: readonly RosRecord[];
}): string[] {
    const asking = input.dhcpClients
        .filter((one) => !yes(one.disabled))
        .map((one) => one.interface ?? "");
    return [...new Set([...input.lines, ...wanPortsOf(input.members), ...asking].filter(Boolean))];
}
