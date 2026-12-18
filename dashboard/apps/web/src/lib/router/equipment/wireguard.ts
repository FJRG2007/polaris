/**
 * WireGuard on a RouterOS router: its own interfaces and peers, read and written
 * through the REST API. Pure, and free of anything server-side so the screen
 * validates with the same schemas. Not the Polaris VPN app (`lib/vpn`): that one
 * runs on machines Polaris installs; this is the router's.
 *
 * Records Polaris writes carry a comment `polaris-wg:<what>` and not the
 * `polaris:` prefix of the reconcile engine: the address and firewall menus belong
 * to the network plan, which would remove a record it did not write.
 *
 * The router makes an interface's private key when the interface is added and
 * never gives it back: no read here asks for it, and the list calls leave it out.
 */

import { z } from "zod";
import { durationSeconds } from "./firewall-time";
import { isWireGuardKey } from "@/lib/vpn/wireguard";

export const INTERFACES = "/interface/wireguard";
export const PEERS = "/interface/wireguard/peers";
export const ADDRESSES = "/ip/address";
export const FILTER = "/ip/firewall/filter";
export const TAG = "polaris-wg:";

/** Fields asked of a list: the private and preshared keys are never among them. */
export const INTERFACE_FIELDS = [
    ".id",
    "name",
    "listen-port",
    "public-key",
    "running",
    "disabled",
    "comment"
] as const;
export const PEER_FIELDS = [
    ".id",
    "interface",
    "public-key",
    "allowed-address",
    "endpoint-address",
    "endpoint-port",
    "persistent-keepalive",
    "last-handshake",
    "rx",
    "tx",
    "disabled",
    "comment"
] as const;

export const MAX_PEERS = 250;
/** A handshake newer than this means the peer is connected (the tunnel re-keys every two minutes). */
export const CONNECTED_SECONDS = 180;
export const DEFAULT_KEEPALIVE = 25;

const HOST = /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;

/** `10.99.0.1/24`: an IPv4 address with its prefix, in range. */
export function parseCidr(value: string): { octets: number[]; prefix: number } | null {
    const found = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value);
    if (!found) return null;
    const octets = found.slice(1, 5).map(Number);
    const prefix = Number(found[5]);
    return octets.every((one) => one <= 255) && prefix <= 32 ? { octets, prefix } : null;
}

const isCidr = (value: string) => parseCidr(value) !== null;
const toInt = (octets: readonly number[]) =>
    ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
const fromInt = (value: number) => [24, 16, 8, 0].map((shift) => (value >>> shift) & 255);

/* ------------------------------------------------------------------ shapes */

const routerId = z.string().uuid();
const interfaceName = z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,14}$/, "badName");
const label = z.string().trim().min(1, "badLabel").max(32, "badLabel");
const port = z.number().int("badPort").min(1, "badPort").max(65_535, "badPort");
const keepalive = z.number().int("badKeepalive").min(0, "badKeepalive").max(65_535, "badKeepalive");

export const interfaceInputSchema = z.object({
    routerId,
    name: interfaceName,
    port,
    /** The router's own address inside the tunnel network, with its prefix: `10.99.0.1/24`. */
    address: z
        .string()
        .trim()
        .refine(isCidr, "badAddress")
        .refine((value) => {
            const prefix = parseCidr(value)?.prefix ?? 0;
            return prefix >= 8 && prefix <= 30;
        }, "badAddress"),
    /** Whether to let the port in through the router's own firewall: asked, never assumed. */
    openFirewall: z.boolean()
});
export type InterfaceInput = z.infer<typeof interfaceInputSchema>;

export const peerInputSchema = z
    .object({
        routerId,
        interface: interfaceName,
        label,
        publicKey: z.string().trim().refine(isWireGuardKey, "badKey"),
        allowedAddress: z.array(z.string().trim().refine(isCidr, "badAddress")).min(1).max(8),
        endpoint: z.string().trim().regex(HOST, "badEndpoint").nullable().default(null),
        endpointPort: port.nullable().default(null),
        keepalive: keepalive.default(0)
    })
    .refine((one) => (one.endpoint === null) === (one.endpointPort === null), {
        message: "badEndpoint",
        path: ["endpoint"]
    });
export type PeerInput = z.infer<typeof peerInputSchema>;

/** A phone or laptop that dials in: its key pair is made here and shown once. */
export const roadWarriorSchema = z.object({
    routerId,
    interface: interfaceName,
    label,
    /** What the device dials: the router's public address or name. */
    endpoint: z.string().trim().regex(HOST, "badEndpoint"),
    /** Send all the device's traffic through the router, or only the tunnel network. */
    fullTunnel: z.boolean(),
    dns: z
        .string()
        .trim()
        .refine((value) => isCidr(`${value}/32`), "badDns")
        .nullable()
        .default(null)
});
export type RoadWarriorInput = z.infer<typeof roadWarriorSchema>;

export const removeInterfaceSchema = z.object({ routerId, name: interfaceName });
export const removePeerSchema = z.object({
    routerId,
    id: z.string().regex(/^\*[0-9A-F]+$/, "badId")
});

/* ----------------------------------------------------------------- records */

export const addressTag = (name: string) => `${TAG}addr:${name}`;
export const firewallTag = (name: string) => `${TAG}fw:${name}`;
export const peerTag = (text: string) => `${TAG}peer:${text}`;

/** The router's own address on the tunnel: `network` is the subnet it belongs to. */
export function addressFields(input: Pick<InterfaceInput, "name" | "address">) {
    return { address: input.address, interface: input.name, comment: addressTag(input.name) };
}

/** Lets the tunnel's UDP port in from anywhere: the rule a peer needs to connect at all. */
export function firewallFields(input: Pick<InterfaceInput, "name" | "port">) {
    return {
        chain: "input",
        protocol: "udp",
        "dst-port": String(input.port),
        action: "accept",
        comment: firewallTag(input.name)
    };
}

export function peerFields(input: PeerInput): Record<string, string> {
    return {
        interface: input.interface,
        "public-key": input.publicKey,
        "allowed-address": input.allowedAddress.join(","),
        ...(input.endpoint !== null
            ? { "endpoint-address": input.endpoint, "endpoint-port": String(input.endpointPort) }
            : {}),
        "persistent-keepalive": `${input.keepalive}s`,
        comment: peerTag(input.label)
    };
}

/**
 * The next free /32 in the tunnel network of the router's own address, skipping the
 * router's, the network and broadcast addresses and every address a peer holds.
 */
export function nextFreeAddress(
    routerAddress: string,
    peers: readonly { allowedAddress: readonly string[] }[]
): string | null {
    const own = parseCidr(routerAddress);
    if (!own) return null;
    const mask = own.prefix === 0 ? 0 : (0xffff_ffff << (32 - own.prefix)) >>> 0;
    const network = (toInt(own.octets) & mask) >>> 0;
    const broadcast = (network | (~mask >>> 0)) >>> 0;
    const taken = new Set<number>([toInt(own.octets)]);
    for (const peer of peers)
        for (const one of peer.allowedAddress) {
            const found = parseCidr(one.includes("/") ? one : `${one}/32`);
            if (found?.prefix === 32) taken.add(toInt(found.octets));
        }
    for (let next = network + 1; next < broadcast; next++)
        if (!taken.has(next >>> 0)) return `${fromInt(next).join(".")}/32`;
    return null;
}

/** The subnet of a router address: `10.99.0.1/24` -> `10.99.0.0/24`. */
export function networkOf(routerAddress: string): string | null {
    const own = parseCidr(routerAddress);
    if (!own) return null;
    const mask = own.prefix === 0 ? 0 : (0xffff_ffff << (32 - own.prefix)) >>> 0;
    return `${fromInt((toInt(own.octets) & mask) >>> 0).join(".")}/${own.prefix}`;
}

/** Whether two IPv4 networks share any address. */
export function overlaps(first: string, second: string): boolean {
    const one = parseCidr(first);
    const other = parseCidr(second);
    if (!one || !other) return false;
    const prefix = Math.min(one.prefix, other.prefix);
    const mask = prefix === 0 ? 0 : (0xffff_ffff << (32 - prefix)) >>> 0;
    return (toInt(one.octets) & mask) >>> 0 === (toInt(other.octets) & mask) >>> 0;
}

const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];

/**
 * The router's own private networks other than its WireGuard ones: what a device on
 * a split tunnel needs to reach besides the tunnel. A dynamic address is a line's,
 * handed out by the provider, never one of the LAN's.
 */
export function lanNetworks(
    addresses: readonly Readonly<Record<string, string>>[],
    tunnels: readonly string[]
): string[] {
    const found = new Set<string>();
    for (const one of addresses) {
        if (one.dynamic === "true" || one.disabled === "true") continue;
        if (tunnels.includes(one.interface ?? "")) continue;
        const network = networkOf(one.address ?? "");
        const prefix = parseCidr(network ?? "")?.prefix ?? 0;
        const inside = (range: string) =>
            overlaps(range, network!) && prefix >= parseCidr(range)!.prefix;
        if (network && PRIVATE.some(inside)) found.add(network);
    }
    return [...found];
}

/** The file a WireGuard app imports, or a QR of it. */
export function clientConfig(input: {
    privateKey: string;
    address: string;
    dns: string | null;
    routerPublicKey: string;
    endpoint: string;
    port: number;
    allowedIps: readonly string[];
    keepalive: number;
}): string {
    return [
        "[Interface]",
        `PrivateKey = ${input.privateKey}`,
        `Address = ${input.address}`,
        ...(input.dns ? [`DNS = ${input.dns}`] : []),
        "",
        "[Peer]",
        `PublicKey = ${input.routerPublicKey}`,
        `Endpoint = ${input.endpoint.includes(":") ? `[${input.endpoint}]` : input.endpoint}:${input.port}`,
        `AllowedIPs = ${input.allowedIps.join(", ")}`,
        ...(input.keepalive > 0 ? [`PersistentKeepalive = ${input.keepalive}`] : []),
        ""
    ].join("\n");
}

/* ------------------------------------------------------------------ reading */

export interface WireguardPeer {
    readonly id: string;
    readonly interface: string;
    readonly label: string;
    readonly publicKey: string;
    readonly allowedAddress: readonly string[];
    readonly endpoint: string | null;
    readonly keepalive: number;
    /** Seconds since the last handshake, null when there has been none. */
    readonly handshakeAgo: number | null;
    readonly connected: boolean;
    readonly rx: number;
    readonly tx: number;
    readonly disabled: boolean;
    /** Written by Polaris, so the screen can say which are its own. */
    readonly own: boolean;
}

export interface WireguardInterface {
    readonly name: string;
    readonly port: number | null;
    readonly publicKey: string;
    readonly running: boolean;
    readonly disabled: boolean;
    readonly address: string | null;
    /** An input rule for the port is in place, Polaris's or the operator's. */
    readonly portOpen: boolean;
    readonly peers: readonly WireguardPeer[];
}

const count = (text: string | undefined): number => {
    const value = Number(text);
    return Number.isFinite(value) && value >= 0 ? value : 0;
};

function labelOf(comment: string | undefined): { label: string; own: boolean } {
    const text = comment ?? "";
    return text.startsWith(peerTag(""))
        ? { label: text.slice(peerTag("").length), own: true }
        : { label: text, own: false };
}

export function readWireguard(
    interfaces: readonly Readonly<Record<string, string>>[],
    peers: readonly Readonly<Record<string, string>>[],
    addresses: readonly Readonly<Record<string, string>>[],
    rules: readonly Readonly<Record<string, string>>[]
): WireguardInterface[] {
    return interfaces.map((record) => {
        const name = record.name ?? "";
        const port = Number(record["listen-port"]);
        const open = rules.some(
            (rule) =>
                rule.chain === "input" &&
                rule.action === "accept" &&
                rule.disabled !== "true" &&
                (rule.protocol ?? "") === "udp" &&
                (rule["dst-port"] ?? "").split(",").includes(String(port))
        );
        return {
            name,
            port: Number.isInteger(port) ? port : null,
            publicKey: record["public-key"] ?? "",
            running: record.running === "true",
            disabled: record.disabled === "true",
            address: addresses.find((one) => one.interface === name)?.address ?? null,
            portOpen: open,
            peers: peers
                .filter((peer) => peer.interface === name)
                .map((peer) => {
                    const ago = durationSeconds(peer["last-handshake"]);
                    const named = labelOf(peer.comment);
                    return {
                        id: peer[".id"] ?? "",
                        interface: name,
                        label: named.label,
                        publicKey: peer["public-key"] ?? "",
                        allowedAddress: (peer["allowed-address"] ?? "").split(",").filter(Boolean),
                        endpoint: peer["endpoint-address"]
                            ? `${peer["endpoint-address"]}:${peer["endpoint-port"] ?? ""}`
                            : null,
                        keepalive: durationSeconds(peer["persistent-keepalive"]) ?? 0,
                        handshakeAgo: ago,
                        connected: ago !== null && ago <= CONNECTED_SECONDS,
                        rx: count(peer.rx),
                        tx: count(peer.tx),
                        disabled: peer.disabled === "true",
                        own: named.own
                    };
                })
        };
    });
}

/** `3 min ago`-style words as numbers for the screen to phrase: the largest whole unit. */
export function ageParts(seconds: number): { unit: "s" | "m" | "h" | "d"; value: number } {
    if (seconds < 60) return { unit: "s", value: seconds };
    if (seconds < 3_600) return { unit: "m", value: Math.floor(seconds / 60) };
    if (seconds < 86_400) return { unit: "h", value: Math.floor(seconds / 3_600) };
    return { unit: "d", value: Math.floor(seconds / 86_400) };
}
