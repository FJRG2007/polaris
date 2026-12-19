/**
 * What a RouterOS router says about its name on the internet (IP Cloud), the
 * ports devices opened through it (UPnP) and what is passing through it right
 * now (connection tracking). Pure, like `ros-dns.ts`: replies in, typed values
 * out, and what a person typed becomes the fields the router is told.
 */

import { z } from "zod";
import type { RosRecord } from "./routeros";
import { durationSeconds } from "./firewall-time";

const bool = (value: string | undefined) => value === "true" || value === "yes";

/* ----------------------------------------------------------------- IP Cloud */

export interface CloudState {
    readonly enabled: boolean;
    /** The name MikroTik gave the router, `<serial>.sn.mynetname.net`; empty until it has one. */
    readonly name: string;
    readonly address: string;
    readonly address6: string;
    /** The router's own word for how the last update went. */
    readonly status: string;
}

export function readCloud(record: RosRecord): CloudState {
    return {
        enabled: bool(record["ddns-enabled"]),
        name: record["dns-name"] ?? "",
        address: record["public-address"] ?? "",
        address6: record["public-address-ipv6"] ?? "",
        status: record.status ?? ""
    };
}

export const cloudSchema = z.object({ routerId: z.string().uuid(), enabled: z.boolean() });

export const cloudFields = (enabled: boolean): Record<string, string> => ({
    "ddns-enabled": enabled ? "yes" : "no"
});

/* --------------------------------------------------------------------- UPnP */

export const MAX_INTERNAL = 8;
const interfaceName = z
    .string()
    .trim()
    .min(1, "badInterface")
    .max(32, "badInterface")
    .regex(/^[^\p{Cc}]*$/u, "badInterface");

export const upnpSchema = z
    .object({
        routerId: z.string().uuid(),
        enabled: z.boolean(),
        internal: z.array(interfaceName).max(MAX_INTERNAL, "tooMany"),
        external: interfaceName.nullable()
    })
    .refine((value) => !value.enabled || (value.internal.length > 0 && value.external !== null), {
        message: "needsInterfaces",
        path: ["internal"]
    })
    .refine((value) => value.external === null || !value.internal.includes(value.external), {
        message: "sameInterface",
        path: ["external"]
    });
export type UpnpInput = z.infer<typeof upnpSchema>;

export interface UpnpState {
    readonly enabled: boolean;
    readonly internal: string[];
    readonly external: string | null;
}

export function readUpnp(settings: RosRecord, interfaces: readonly RosRecord[]): UpnpState {
    const of = (type: string) =>
        interfaces
            .filter((one) => one.type === type && !bool(one.disabled))
            .map((one) => one.interface ?? "")
            .filter(Boolean);
    return {
        enabled: bool(settings.enabled),
        internal: of("internal"),
        external: of("external")[0] ?? null
    };
}

/** The records to add and remove in `/ip/upnp/interfaces` so they are exactly the chosen ones. */
export function planUpnpInterfaces(
    existing: readonly RosRecord[],
    internal: readonly string[],
    external: string | null
): { add: Record<string, string>[]; remove: string[] } {
    const wanted = new Map<string, string>();
    for (const name of internal) wanted.set(`${name}\u0000internal`, name);
    if (external) wanted.set(`${external}\u0000external`, external);
    const have = new Set<string>();
    const remove: string[] = [];
    for (const one of existing) {
        const key = `${one.interface}\u0000${one.type}`;
        if (wanted.has(key) && !have.has(key)) have.add(key);
        else if (one[".id"]) remove.push(one[".id"]);
    }
    const add = [...wanted.entries()]
        .filter(([key]) => !have.has(key))
        .map(([key, name]) => ({ interface: name, type: key.split("\u0000")[1]! }));
    return { add, remove };
}

export interface UpnpMapping {
    readonly id: string;
    readonly protocol: string;
    /** The port opened on the internet side. */
    readonly externalPort: string;
    readonly clientIp: string;
    readonly clientPort: string;
    /** The device's name from the Clients list; empty when it is not there. */
    readonly clientName: string;
    /** What the device said the port was for. */
    readonly description: string;
}

/**
 * The ports devices opened themselves: the router's own, dynamic, destination NAT
 * rules. Rules a person wrote are not dynamic and stay out of this list.
 */
export function readUpnpMappings(
    nat: readonly RosRecord[],
    names: ReadonlyMap<string, string>
): UpnpMapping[] {
    return nat
        .filter(
            (one) =>
                bool(one.dynamic) &&
                one.chain === "dstnat" &&
                one.action === "dst-nat" &&
                (one["to-addresses"] ?? "") !== "" &&
                !/dummy/i.test(one.comment ?? "")
        )
        .map((one) => {
            const clientIp = one["to-addresses"]!;
            return {
                id: one[".id"] ?? "",
                protocol: one.protocol ?? "",
                externalPort: one["dst-port"] ?? "",
                clientIp,
                clientPort: one["to-ports"] ?? one["dst-port"] ?? "",
                clientName: names.get(clientIp) ?? "",
                description: one.comment ?? ""
            };
        })
        .sort(
            (a, b) =>
                a.clientIp.localeCompare(b.clientIp) || a.externalPort.localeCompare(b.externalPort)
        );
}

/** The interfaces a person may pick for UPnP: every enabled one the router has. */
export function interfaceChoices(interfaces: readonly RosRecord[]): string[] {
    return interfaces
        .filter((one) => !bool(one.disabled) && (one.name ?? "") !== "")
        .map((one) => one.name!)
        .sort((a, b) => a.localeCompare(b));
}

/* -------------------------------------------------------------- connections */

/** The most records read from the router for one page: a busy one has hundreds of thousands. */
export const MAX_SCAN = 50_000;
export const CONNECTION_PAGE = 50;

export const CONNECTION_PROTOCOLS = ["tcp", "udp", "icmp", "other"] as const;

export const connectionQuerySchema = z.object({
    routerId: z.string().uuid(),
    protocol: z.enum(CONNECTION_PROTOCOLS).nullable().default(null),
    /** A address, or the start of one: `10.0.0.`. */
    src: z
        .string()
        .trim()
        .max(45)
        .regex(/^[0-9a-f.:]*$/i, "badAddress")
        .default(""),
    dst: z
        .string()
        .trim()
        .max(45)
        .regex(/^[0-9a-f.:]*$/i, "badAddress")
        .default(""),
    /** Part of a device's name from the Clients list, or its address. */
    client: z.string().trim().max(64).default(""),
    offset: z.number().int().min(0).max(MAX_SCAN).default(0),
    /** Read the router again instead of the read a moment ago: the Refresh button. */
    fresh: z.boolean().default(false)
});
export type ConnectionQuery = z.infer<typeof connectionQuerySchema>;

export const killSchema = z.object({
    routerId: z.string().uuid(),
    id: z.string().regex(/^\*[0-9A-F]+$/)
});

export interface Endpoint {
    readonly ip: string;
    readonly port: string;
}

/** `10.0.0.5:51234` or `10.0.0.5` (ICMP has no port). */
export function splitEndpoint(value: string | undefined): Endpoint {
    const text = value ?? "";
    const cut = text.lastIndexOf(":");
    if (cut <= 0 || text.indexOf(":") !== cut) return { ip: text, port: "" };
    return { ip: text.slice(0, cut), port: text.slice(cut + 1) };
}

export interface Connection {
    readonly id: string;
    readonly protocol: string;
    readonly src: Endpoint;
    readonly dst: Endpoint;
    readonly clientName: string;
    readonly state: string;
    readonly timeoutSeconds: number | null;
    readonly bytes: number;
}

export const CONNECTION_FIELDS = [
    ".id",
    "protocol",
    "src-address",
    "dst-address",
    "tcp-state",
    "timeout",
    "orig-bytes",
    "repl-bytes"
] as const;

export function readConnection(
    record: RosRecord,
    names: ReadonlyMap<string, string>
): Connection | null {
    const id = record[".id"];
    if (!id) return null;
    const src = splitEndpoint(record["src-address"]);
    return {
        id,
        protocol: record.protocol ?? "",
        src,
        dst: splitEndpoint(record["dst-address"]),
        clientName: names.get(src.ip) ?? "",
        state: record["tcp-state"] ?? "",
        timeoutSeconds: durationSeconds(record.timeout),
        bytes: (Number(record["orig-bytes"]) || 0) + (Number(record["repl-bytes"]) || 0)
    };
}

export interface ConnectionTotals {
    readonly all: number;
    readonly tcp: number;
    readonly udp: number;
    readonly other: number;
    /** More connections than were read: the totals count only what was. */
    readonly cut: boolean;
}

export interface ConnectionPage {
    readonly rows: Connection[];
    readonly totals: ConnectionTotals;
    readonly matching: number;
    readonly offset: number;
    readonly hasMore: boolean;
}

/** Filters, orders (busiest first) and pages the connections of one read. */
export function pageConnections(
    records: readonly RosRecord[],
    query: ConnectionQuery,
    names: ReadonlyMap<string, string>
): ConnectionPage {
    const read = records.slice(0, MAX_SCAN).flatMap((one) => readConnection(one, names) ?? []);
    const kind = (one: Connection) =>
        one.protocol === "tcp" || one.protocol === "udp" ? one.protocol : "other";
    const totals: ConnectionTotals = {
        all: read.length,
        tcp: read.filter((one) => one.protocol === "tcp").length,
        udp: read.filter((one) => one.protocol === "udp").length,
        other: read.filter((one) => kind(one) === "other").length,
        cut: records.length > MAX_SCAN
    };
    const client = query.client.toLowerCase();
    const clientIps = new Set<string>();
    if (client) {
        for (const [ip, name] of names) if (name.toLowerCase().includes(client)) clientIps.add(ip);
    }
    const found = read
        .filter((one) => {
            if (
                query.protocol === "other"
                    ? kind(one) !== "other"
                    : query.protocol && one.protocol !== query.protocol
            )
                return false;
            if (query.src && !one.src.ip.startsWith(query.src)) return false;
            if (query.dst && !one.dst.ip.startsWith(query.dst)) return false;
            if (client && !clientIps.has(one.src.ip) && !one.src.ip.startsWith(client))
                return false;
            return true;
        })
        .sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id));
    const rows = found.slice(query.offset, query.offset + CONNECTION_PAGE);
    return {
        rows,
        totals,
        matching: found.length,
        offset: query.offset,
        hasMore: query.offset + rows.length < found.length
    };
}

/** Every address a device is known by, to the name it carries in the Clients list. */
export function namesByAddress(
    clients: readonly {
        readonly name: string;
        readonly ip: string | null;
        readonly ips: readonly string[];
    }[]
): Map<string, string> {
    const names = new Map<string, string>();
    for (const one of clients) {
        if (!one.name) continue;
        for (const ip of one.ip ? [one.ip, ...one.ips] : one.ips)
            if (!names.has(ip)) names.set(ip, one.name);
    }
    return names;
}
