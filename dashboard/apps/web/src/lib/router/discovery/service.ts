/**
 * Finding the UniFi gear and the router on this server's network, so nobody
 * has to know an address to add one.
 *
 * The dashboard runs on a container bridge, where a broadcast reaches nothing,
 * so the search is unicast: the discovery request goes to every address of the
 * networks the host is on (published by the local-name responder, which runs
 * on the host network), and each UniFi device answers the sender. A reply
 * crosses the bridge's NAT like any other. Broadcasts are sent too, which is
 * what reaches a device when the dashboard does run on the host network.
 *
 * Controllers are then looked for where one can be: the router, every device
 * that answered, the host itself and its LAN neighbors (the host's neighbor
 * table, read through the responder as storage does) - a port that opens
 * first, and only then the unauthenticated page that says what it is. Nothing
 * here signs in or sends a credential.
 *
 * Every step is bounded: at most `MAX_SWEEP` addresses (plus the broadcasts,
 * the router and the factory address), at most `MAX_PROBED`
 * hosts asked about controllers, each wait timed. Server-only.
 */

import { Socket } from "node:net";
import { Agent, fetch } from "undici";
import { createSocket } from "node:dgram";
import { readFile } from "node:fs/promises";
import { getHostLanIps } from "@/lib/host-address";
import { parseOwnNetworks } from "@/lib/own-networks";
import { readNeighbourTable } from "@/lib/storage-whereabouts/neighbours";
import { isIpv4, isPrivateIp } from "@polaris/core";
import { UBNT_PORT, UBNT_REQUEST, parseUbntReply, type UbntDevice } from "./ubnt";
import {
    APPLICATION_PORT,
    CONSOLE_PORT,
    answersAsApplication,
    readApplicationStatus,
    readConsoleSystem,
    type FoundController
} from "./controllers";

/** A /23's worth: past that the host's network is cut to the /24 it sits in. */
export const MAX_SWEEP = 512;
/** How many hosts are asked whether they run a controller. */
export const MAX_PROBED = 64;
const LISTEN_MS = 2_500;
const CONNECT_MS = 800;
const HTTP_MS = 2_500;
const CONNECT_PARALLEL = 32;
const MAX_BODY = 16_384;
/** Where a UniFi device with no lease answers: its factory fallback address. */
export const FACTORY_ADDRESS = "192.168.1.20";

export interface FoundDevice extends UbntDevice {
    /** Whether a controller seen in this search also answered as this device (a console). */
    readonly isController: boolean;
}

export interface DiscoveryResult {
    /** The host's default gateway: the router this server reaches the internet through. */
    readonly gateway: string | null;
    readonly gatewayMac: string | null;
    readonly hostAddresses: readonly string[];
    readonly networks: readonly string[];
    readonly devices: readonly FoundDevice[];
    readonly controllers: readonly FoundController[];
    /** No network was published to search: only broadcasts and the factory address went out. */
    readonly limited: boolean;
    readonly searched: number;
}

/** What a search reads from the outside world; replaced in tests. */
export interface DiscoverySource {
    readonly hostNetworks: () => Promise<{
        networks: readonly string[];
        gateway: string | null;
        hostAddresses: readonly string[];
        neighbors: readonly { address: string; mac: string }[];
    }>;
    readonly askUbnt: (targets: readonly string[], ms: number) => Promise<UbntDevice[]>;
    readonly openPorts: (
        targets: readonly { address: string; port: number }[],
        ms: number
    ) => Promise<{ address: string; port: number }[]>;
    readonly getText: (url: string, ms: number) => Promise<{ status: number; text: string } | null>;
}

function ipToNumber(ip: string): number {
    return ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
}

function numberToIp(value: number): string {
    return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

/**
 * Every host address of the networks, the host's own left out, at most
 * `MAX_SWEEP` in all; a network too large for that is cut to the /24 around
 * the host address on it. Private IPv4 only. Pure.
 */
export function sweepTargets(
    networks: readonly string[],
    hostAddresses: readonly string[]
): string[] {
    const targets = new Set<string>();
    for (const network of networks) {
        const [address, bitsText] = network.split("/");
        const bits = Number(bitsText);
        if (!address || !isIpv4(address) || !isPrivateIp(address)) continue;
        if (!Number.isInteger(bits) || bits < 8 || bits > 30) continue;
        const wide = 2 ** (32 - bits) > MAX_SWEEP;
        const prefix = wide ? 24 : bits;
        const size = 2 ** (32 - prefix);
        const start = (ipToNumber(address) & ~(size - 1)) >>> 0;
        for (let offset = 1; offset < size - 1; offset++) {
            if (targets.size >= MAX_SWEEP) return [...targets];
            const ip = numberToIp((start + offset) >>> 0);
            if (!hostAddresses.includes(ip)) targets.add(ip);
        }
    }
    return [...targets];
}

/** The directed broadcast of each network, and the limited one. Pure. */
export function broadcastTargets(networks: readonly string[]): string[] {
    const found = new Set<string>(["255.255.255.255"]);
    for (const network of networks) {
        const [address, bitsText] = network.split("/");
        const bits = Number(bitsText);
        if (!address || !isIpv4(address) || !Number.isInteger(bits) || bits < 8 || bits > 30)
            continue;
        const size = 2 ** (32 - bits);
        found.add(numberToIp(((ipToNumber(address) & ~(size - 1)) + size - 1) >>> 0));
    }
    return [...found];
}

/** How long a neighbor table read through the responder answers again: each read is an exec. */
const NEIGHBORS_MS = 60_000;
let neighborCache: { at: number; list: { address: string; mac: string }[] } | null = null;

/** The host's LAN neighbors, read from the local-name responder's view of the host. */
export async function readNeighbors(): Promise<{ address: string; mac: string }[]> {
    if (neighborCache && Date.now() - neighborCache.at < NEIGHBORS_MS) return neighborCache.list;
    const table = await readNeighbourTable().catch(() => new Map<string, string>());
    const list = [...table].map(([address, mac]) => ({ address, mac }));
    neighborCache = { at: Date.now(), list };
    return list;
}

const IP_FILE = () => process.env.POLARIS_HOST_IP_FILE ?? "/run/polaris-host/host-ip";

/** The host's default gateway alone, with no search: what a router form starts from. */
export async function hostGateway(): Promise<string | null> {
    return (await ownNetworks()).gateway;
}

async function ownNetworks() {
    const [raw, hostAddresses] = await Promise.all([
        readFile(`${IP_FILE()}nets`, "utf8").catch(() => ""),
        getHostLanIps().catch(() => [] as string[])
    ]);
    const own = parseOwnNetworks(raw, hostAddresses);
    const gateway = own.routers.find((one) => isIpv4(one) && isPrivateIp(one)) ?? null;
    return { own, gateway, hostAddresses };
}

async function hostNetworks() {
    const [{ own, gateway, hostAddresses }, neighbors] = await Promise.all([
        ownNetworks(),
        readNeighbors()
    ]);
    const networks = own.networks.filter((network) => {
        const address = network.split("/")[0] ?? "";
        return isIpv4(address) && isPrivateIp(address);
    });
    return { networks, gateway, hostAddresses, neighbors };
}

/** One socket, the request to every target, and every reply heard until the time is up. */
function askUbnt(targets: readonly string[], ms: number): Promise<UbntDevice[]> {
    return new Promise((resolve) => {
        const socket = createSocket("udp4");
        const found = new Map<string, UbntDevice>();
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                socket.close();
            } catch {
                // Already closed by an error.
            }
            resolve([...found.values()]);
        };
        const timer = setTimeout(finish, ms);
        socket.on("error", finish);
        socket.on("message", (message, from) => {
            const device = parseUbntReply(new Uint8Array(message), from.address);
            if (device && !found.has(device.mac)) found.set(device.mac, device);
        });
        socket.bind(0, () => {
            try {
                socket.setBroadcast(true);
            } catch {
                // Unicast still works.
            }
            for (const target of targets)
                socket.send(UBNT_REQUEST, UBNT_PORT, target, () => undefined);
        });
    });
}

function portOpen(address: string, port: number, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = new Socket();
        const end = (open: boolean) => {
            socket.destroy();
            resolve(open);
        };
        socket.setTimeout(ms, () => end(false));
        socket.once("error", () => end(false));
        socket.connect(port, address, () => end(true));
    });
}

async function openPorts(
    targets: readonly { address: string; port: number }[],
    ms: number
): Promise<{ address: string; port: number }[]> {
    const open: { address: string; port: number }[] = [];
    for (let at = 0; at < targets.length; at += CONNECT_PARALLEL) {
        const batch = targets.slice(at, at + CONNECT_PARALLEL);
        const answers = await Promise.all(batch.map((one) => portOpen(one.address, one.port, ms)));
        batch.forEach((one, index) => answers[index] && open.push(one));
    }
    return open;
}

/** Equipment ships a self-signed certificate; nothing secret is sent, only read. */
const unverified = new Agent({ connect: { rejectUnauthorized: false, timeout: CONNECT_MS * 2 } });

async function getText(url: string, ms: number): Promise<{ status: number; text: string } | null> {
    try {
        const response = await fetch(url, {
            dispatcher: unverified,
            redirect: "manual",
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(ms)
        });
        const reader = response.body?.getReader();
        let text = "";
        if (reader) {
            const decoder = new TextDecoder();
            while (text.length < MAX_BODY) {
                const { done, value } = await reader.read();
                if (done) break;
                text += decoder.decode(value, { stream: true });
            }
            void reader.cancel().catch(() => undefined);
        }
        return { status: response.status, text: text.slice(0, MAX_BODY) };
    } catch {
        return null;
    }
}

export const liveSource: DiscoverySource = { hostNetworks, askUbnt, openPorts, getText };

async function identify(
    source: DiscoverySource,
    target: { address: string; port: number }
): Promise<FoundController | null> {
    const base = `https://${target.address}:${target.port}`;
    if (target.port === APPLICATION_PORT) {
        const answer = await source.getText(`${base}/status`, HTTP_MS);
        const status = answer?.status === 200 ? readApplicationStatus(answer.text) : null;
        return status
            ? { ...target, kind: "application", name: null, version: status.version, network: true }
            : null;
    }
    const answer = await source.getText(`${base}/api/system`, HTTP_MS);
    const system = answer?.status === 200 ? readConsoleSystem(answer.text) : null;
    if (!system) return null;
    const app = await source.getText(`${base}/proxy/network/status`, HTTP_MS);
    const status = app?.status === 200 ? readApplicationStatus(app.text) : null;
    // Only a page in place of the status says the application is not there; a
    // console that wants a sign-in, or did not answer in time, may still run it
    // and keeps being offered.
    const without = app?.status === 200 && !answersAsApplication(app.text);
    return {
        ...target,
        kind: "console",
        name: system.name,
        version: status?.version ?? null,
        network: !without
    };
}

/** Search this server's network. Bounded in time and in the number of hosts asked. */
export async function discoverNetwork(
    source: DiscoverySource = liveSource
): Promise<DiscoveryResult> {
    const host = await source.hostNetworks();
    const sweep = sweepTargets(host.networks, host.hostAddresses);
    // Neighbors off the swept networks (a second subnet the host routes to) are
    // asked too, private ones only and within the same bound as the sweep.
    const neighbors = host.neighbors
        .map(({ address }) => address)
        .filter((ip) => isIpv4(ip) && isPrivateIp(ip));
    const unicast = [...new Set([...sweep, ...neighbors])].slice(0, MAX_SWEEP);
    const extra = [
        ...broadcastTargets(host.networks),
        ...(host.gateway ? [host.gateway] : []),
        FACTORY_ADDRESS
    ];
    const targets = [...new Set([...unicast, ...extra])].filter(
        (ip) => !host.hostAddresses.includes(ip)
    );
    const devices = await source.askUbnt(targets, LISTEN_MS);

    const candidates = [
        ...(host.gateway ? [host.gateway] : []),
        ...devices.map(({ address }) => address),
        ...host.hostAddresses,
        ...host.neighbors.map(({ address }) => address)
    ].filter((ip) => isIpv4(ip) && isPrivateIp(ip));
    const probed = [...new Set(candidates)].slice(0, MAX_PROBED);
    const open = await source.openPorts(
        probed.flatMap((address) => [
            { address, port: CONSOLE_PORT },
            { address, port: APPLICATION_PORT }
        ]),
        CONNECT_MS
    );
    const controllers = (await Promise.all(open.map((one) => identify(source, one)))).filter(
        (one): one is FoundController => one !== null
    );
    const controllerAt = new Set(controllers.map(({ address }) => address));
    const gatewayMac = host.neighbors.find(({ address }) => address === host.gateway)?.mac ?? null;
    return {
        gateway: host.gateway,
        gatewayMac,
        hostAddresses: host.hostAddresses,
        networks: host.networks,
        devices: devices
            .map((device) => ({ ...device, isController: controllerAt.has(device.address) }))
            .sort((a, b) => ipToNumber(a.address) - ipToNumber(b.address)),
        controllers: controllers.sort(
            (a, b) => ipToNumber(a.address) - ipToNumber(b.address) || a.port - b.port
        ),
        limited: host.networks.length === 0,
        searched: targets.length
    };
}

/** How long one search answers every screen that asks: the network does not change by the second. */
const REUSE_MS = 15_000;
let running: Promise<DiscoveryResult> | null = null;
let last: { at: number; result: DiscoveryResult } | null = null;

/** One search at a time for the whole server, and the last one reused for a moment. */
export function discoverShared(fresh = false): Promise<DiscoveryResult> {
    if (!fresh && last && Date.now() - last.at < REUSE_MS) return Promise.resolve(last.result);
    running ??= discoverNetwork()
        .then((result) => {
            last = { at: Date.now(), result };
            return result;
        })
        .finally(() => {
            running = null;
        });
    return running;
}
