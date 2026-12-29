/**
 * What a private path between two servers is made of - the half that decides.
 *
 * A private name is a container's name on one machine's networks, so nothing on
 * another machine can look it up. A path gives it an answer there: a stand-in on the
 * calling server that carries the service's names and ports, joined by an encrypted
 * tunnel to an end beside the service itself. A caller dials the same name and port
 * wherever either of them runs.
 *
 * One path carries one service and nothing else, so a server that is taken over can
 * reach through it only what it could already call. Pure.
 */

import { isIP } from "node:net";
import { isPrivateIp } from "@polaris/core";
import { FIRST_PATH_PORT, LAST_PATH_PORT } from "./ports";
import * as wg from "@/lib/deploy/wireguard/tunnel-config";
import { FORWARDER_IMAGE, type ComposeSpecService } from "@polaris/deploy";

export const PATH_STATES = ["starting", "up", "down"] as const;
export type PathState = (typeof PATH_STATES)[number];

export function readPathState(value: string): PathState {
    return PATH_STATES.find((one) => one === value) ?? "starting";
}

export function freePathPort(used: Iterable<number>): number | null {
    const taken = new Set(used);
    for (let port = FIRST_PATH_PORT; port <= LAST_PATH_PORT; port += 1)
        if (!taken.has(port)) return port;
    return null;
}

export interface PathServer {
    readonly id: string;
    readonly kind: string;
    readonly host: { readonly address: string } | null;
}

function dialable(server: PathServer): "public" | "near" | "no" {
    if (server.kind === "local" || !server.host) return "no";
    const { address } = server.host;
    return isIP(address) && isPrivateIp(address) ? "near" : "public";
}

/**
 * The servers that can be the one dialed, the likeliest first. Never the one Polaris
 * runs on: at home it sits behind a router that forwards nothing, while every other
 * server is already reached at the address it was added with.
 */
export function listeners<T extends PathServer>(from: T, at: T): T[] {
    const rank = { public: 0, near: 1, no: 2 } as const;
    return [from, at]
        .filter((server) => dialable(server) !== "no")
        .sort((a, b) => rank[dialable(a)] - rank[dialable(b)]);
}

/** The port the ends' own status is served on: any the path does not carry. */
export function statusPortFor(ports: readonly number[]): number {
    let port = 9080;
    while (ports.includes(port)) port += 1;
    return port;
}

export function cleanPorts(ports: readonly unknown[]): number[] {
    const valid = ports.filter(
        (port): port is number =>
            typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535
    );
    return [...new Set(valid)].sort((a, b) => a - b);
}

export function readPorts(raw: string): number[] {
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? cleanPorts(parsed) : [];
    } catch {
        return [];
    }
}

/** The ports a service is called on in these variables: `<name>:<port>`. */
export function mentionedPorts(
    env: Readonly<Record<string, string>>,
    names: readonly string[]
): number[] {
    const known = names.filter(Boolean).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (known.length === 0) return [];
    const found: number[] = [];
    const pattern = new RegExp(`(?:^|[^a-z0-9.-])(?:${known.join("|")}):(\\d{1,5})(?!\\d)`, "gi");
    for (const value of Object.values(env))
        for (const match of value.matchAll(pattern)) found.push(Number(match[1]));
    return cleanPorts(found);
}

/** A port as it is carried: where the caller dials it and where the service listens. */
/** As long as the last copy and the start of a large service may take. */
const HOLD_SECONDS = 1800;

export interface CarriedPort {
    readonly port: number;
    /** The service's own port, which differs for a name called without one. */
    readonly to: number;
}

export interface PathKeys {
    readonly atPrivateKey: string;
    readonly atPublicKey: string;
    readonly fromPrivateKey: string;
    readonly fromPublicKey: string;
}

export interface PathConfigInput {
    readonly keys: PathKeys;
    readonly listen: "at" | "from";
    readonly listenPort: number;
    /** host:port of the listening server, as the other one dials it. */
    readonly endpoint: string;
    readonly carried: readonly CarriedPort[];
    /** The service's container name, as the end beside it resolves it. */
    readonly origin: string;
    /** Hold what arrives before the service has answered for the first time. */
    readonly hold?: boolean;
}

/**
 * Both ends' files. Every path is alone in its own pair of containers, so they all
 * use the same two addresses inside the tunnel.
 */
export function pathConfigs(input: PathConfigInput): {
    readonly at: string;
    readonly from: string;
} {
    const { publicAddress: atAddress, peerAddress: fromAddress } = wg.slotAddresses(0);
    const { keys } = input;
    for (const key of Object.values(keys))
        if (!wg.isWireguardKey(key)) throw new Error("A path key is not a WireGuard key");
    if (!wg.isHostPort(input.endpoint))
        throw new Error("The listening server's address is not a host and port");
    const end = (side: "at" | "from"): string[] => {
        const own = side === "at" ? atAddress : fromAddress;
        const other = side === "at" ? fromAddress : atAddress;
        const listening = input.listen === side;
        return [
            "[Interface]",
            `PrivateKey = ${side === "at" ? keys.atPrivateKey : keys.fromPrivateKey}`,
            `Address = ${own}/32`,
            ...(listening ? [`ListenPort = ${input.listenPort}`] : []),
            "",
            "[Peer]",
            `PublicKey = ${side === "at" ? keys.fromPublicKey : keys.atPublicKey}`,
            ...(listening ? [] : [`Endpoint = ${input.endpoint}`]),
            `AllowedIPs = ${other}/32`,
            ...(listening ? [] : [`PersistentKeepalive = ${wg.KEEPALIVE_SECONDS}`]),
            ""
        ];
    };
    const at = end("at");
    const from = end("from");
    for (const { port, to } of input.carried) {
        const target = `${input.origin}:${to}`;
        if (!wg.isHostPort(target)) throw new Error("The service's address is not a host and port");
        at.push(
            "[TCPClientTunnel]",
            `BindAddress = 0.0.0.0:${port}`,
            `Target = ${fromAddress}:${port}`,
            ""
        );
        from.push("[TCPServerTunnel]", `ListenPort = ${port}`, `Target = ${target}`, ...(input.hold ? [`WaitForTarget = ${HOLD_SECONDS}`] : []), "");
    }
    return { at: at.join("\n"), from: from.join("\n") };
}

/**
 * The container that answers to the service's names on the calling server.
 *
 * Apart from the tunnel, so it is only there once the tunnel is up and giving or taking
 * a name never restarts the tunnel under the connections it carries: an end that starts
 * again can take twenty seconds to be heard from. A half-closed connection is held for
 * an hour, because a caller that is done sending is still waiting for its answer.
 */
export function namesService(input: {
    readonly helper: string;
    readonly container: string;
    readonly ports: readonly number[];
    readonly network: string;
    readonly networkAliases: Readonly<Record<string, readonly string[]>>;
}): ComposeSpecService {
    const { helper, ports } = input;
    const listen = (port: number) => {
        const options = `${port},fork,reuseaddr,nodelay,backlog=1024`;
        const to = `TCP4:${helper}:${port},nodelay`;
        return [
            `socat -t 3600 TCP4-LISTEN:${options} ${to} & pids="$pids $!";`,
            // Best effort: a network without IPv6 has nothing to listen on.
            `socat -t 3600 TCP6-LISTEN:${options},ipv6only=1 ${to} 2>/dev/null &`
        ].join(" ");
    };
    return {
        name: `${helper}-names`,
        image: FORWARDER_IMAGE,
        pullPolicy: "missing",
        env: {},
        ports: [],
        volumes: [],
        labels: {},
        networks: [...new Set([input.network, ...Object.keys(input.networkAliases)])],
        aliases: [input.container],
        networkAliases: input.networkAliases,
        entrypoint: ["sh", "-c"],
        command: [
            [
                'pids="";',
                ...ports.map(listen),
                "while sleep 5; do for p in $pids; do kill -0 $p 2>/dev/null || exit 1; done; done"
            ].join(" ")
        ],
        restart: "unless-stopped"
    };
}

/** How long a path nothing needs any more is kept: a deploy or a move in progress
 *  can want it back. */
export const UNUSED_FOR_MS = 10 * 60_000;
