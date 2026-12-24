/**
 * Finding the TVs and speakers on the networks this server can reach.
 *
 * Done on the server and never in the browser. Polaris' web process sits behind a
 * container bridge where multicast does not reach the LAN but a datagram or a
 * connection to one address does, so - like the camera sweep - every address of
 * the host's own network and of each network it holds a leg on is asked, rather
 * than waiting on a multicast answer that may never come:
 *
 * - a TCP knock on 8008 (Google Cast's setup page), 8060 (Roku ECP) and 6466
 *   (the Android TV remote), each then asked who it is;
 * - a unicast SSDP search to port 1900, whose answer names a device description
 *   (DLNA renderers: most TVs, receivers and speakers).
 *
 * A multicast SSDP search is sent as well, which costs nothing and finds
 * renderers on a network the sweep does not cover. Results are merged by
 * address and kept for a minute.
 *
 * Server-only.
 */

import { Socket } from "node:net";
import { createSocket } from "node:dgram";
import { isPrivateIp } from "@polaris/core";
import { parseEurekaInfo } from "./cast-protocol";
import { getHostLanIps } from "@/lib/host-address";
import { parseDeviceInfo, ROKU_PORT } from "./roku";
import { RENDERER_TYPE, SSDP_ADDRESS, SSDP_PORT, locationOfAnswer, rendererFromDescription, searchMessage, type Renderer } from "./dlna";

export type TvProtocol = "cast" | "dlna" | "roku" | "androidtv";

export interface TvUnit {
    /** What it is called on its own screen. */
    readonly name: string;
    readonly model: string;
    readonly manufacturer: string;
    readonly address: string;
    readonly protocols: readonly TvProtocol[];
    /** The DLNA description, when it has one. */
    readonly renderer: Renderer | null;
    readonly network?: { readonly cidr: string; readonly name: string | null };
}

/** A unit while it is being filled in. */
type Unit = { -readonly [K in keyof TvUnit]: K extends "protocols" ? TvProtocol[] : TvUnit[K] };

const ANDROID_TV_PORT = 6466;
const CAST_SETUP_PORT = 8008;
const CONCURRENCY = 64;
const CACHE_MS = 60_000;

/** The address of a host that belongs to the same network as `device`, for a
 *  TV to call back on. The network is the /24 around the address unless the
 *  candidate says it is wider; with no match the first candidate stands. */
export function pickLocalAddress(
    device: string,
    candidates: ReadonlyArray<{ readonly address: string; readonly cidr?: string }>
): string | null {
    const same24 = (a: string, b: string): boolean => a.split(".").slice(0, 3).join(".") === b.split(".").slice(0, 3).join(".");
    const inside = (candidate: { address: string; cidr?: string }): boolean => {
        if (candidate.cidr) {
            const [base, bits] = candidate.cidr.split("/");
            const prefix = Number(bits);
            if (base && prefix >= 8 && prefix <= 30) {
                const toInt = (ip: string): number => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
                const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
                return ((toInt(device) & mask) >>> 0) === ((toInt(base) & mask) >>> 0);
            }
        }
        return same24(device, candidate.address);
    };
    return candidates.find(inside)?.address ?? candidates[0]?.address ?? null;
}

/** Every host address of a network, never wider than a /24 around `address`. */
export function sweepTargets(address: string, cidr?: string): string[] {
    const prefix = cidr ? Number(cidr.split("/")[1]) : 24;
    const base = (cidr && prefix >= 24 ? cidr.split("/")[0]! : address).split(".").slice(0, 3);
    if (base.length !== 3) return [];
    const targets: string[] = [];
    for (let host = 1; host < 255; host++) {
        const candidate = `${base.join(".")}.${host}`;
        if (candidate !== address) targets.push(candidate);
    }
    return targets;
}

export function portOpen(address: string, port: number, timeoutMs = 700): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = new Socket();
        const done = (open: boolean): void => {
            socket.destroy();
            resolve(open);
        };
        socket.setTimeout(timeoutMs, () => done(false));
        socket.once("error", () => done(false));
        socket.connect(port, address, () => done(true));
    });
}

async function fetchText(url: string, timeoutMs = 3000): Promise<string | null> {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        return response.ok ? await response.text() : null;
    } catch {
        return null;
    }
}

async function pool<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
    let at = 0;
    await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
            while (at < items.length) await work(items[at++]!);
        })
    );
}

/** The networks to look through: the host's own, and every leg. */
async function networks(): Promise<Array<{ address: string; cidr?: string; name: string | null }>> {
    const own = await getHostLanIps().catch((): string[] => []);
    const legs = await import("@/lib/router/equipment/leg-service")
        .then((module) => module.legNetworks())
        .catch(() => []);
    return [
        ...own.map((address) => ({ address, name: null })),
        ...legs.map((leg) => ({ address: leg.address, cidr: leg.network, name: leg.name }))
    ];
}

/** Every local address of this host, with the network each is on. */
export async function hostAddresses(): Promise<Array<{ address: string; cidr?: string }>> {
    return (await networks()).map(({ address, cidr }) => ({ address, ...(cidr ? { cidr } : {}) }));
}

/** SSDP answers from one socket: a unicast search to every target and a
 *  multicast one, collected for the window. Returns address -> description URL. */
async function ssdpLocations(targets: readonly string[], windowMs: number): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    await new Promise<void>((resolve) => {
        socket.on("error", () => resolve());
        socket.on("message", (message, remote) => {
            const location = locationOfAnswer(message.toString("utf8"));
            if (location) found.set(remote.address, location);
        });
        socket.bind(() => {
            try {
                socket.setMulticastTTL(2);
            } catch {
                // A host that refuses still sends the unicast searches.
            }
            const multicast = Buffer.from(searchMessage());
            socket.send(multicast, SSDP_PORT, SSDP_ADDRESS, () => undefined);
            for (const target of targets) {
                socket.send(Buffer.from(searchMessage(RENDERER_TYPE, `${target}:${SSDP_PORT}`)), SSDP_PORT, target, () => undefined);
            }
            setTimeout(resolve, windowMs);
        });
    });
    try {
        socket.close();
    } catch {
        // Already closed.
    }
    return found;
}

type TargetNetwork = { cidr: string; name: string | null } | null;

async function discoverNow(): Promise<TvUnit[]> {
    const nets = await networks();
    const targetMap = new Map<string, TargetNetwork>();
    for (const net of nets) {
        for (const target of sweepTargets(net.address, net.cidr)) {
            if (isPrivateIp(target) && !targetMap.has(target)) {
                targetMap.set(target, net.cidr ? { cidr: net.cidr, name: net.name } : null);
            }
        }
    }
    return scan(targetMap);
}

/** Ask these addresses, and whatever answers a multicast search, what they are. */
async function scan(targetMap: ReadonlyMap<string, TargetNetwork>): Promise<TvUnit[]> {
    const targets = [...targetMap.keys()];
    const units = new Map<string, Unit>();
    const unit = (address: string): Unit => {
        let entry = units.get(address);
        if (!entry) {
            const network = targetMap.get(address);
            entry = { name: "", model: "", manufacturer: "", address, protocols: [], renderer: null, ...(network ? { network } : {}) };
            units.set(address, entry);
        }
        return entry;
    };
    const add = (entry: Unit, protocol: TvProtocol): void => {
        if (!entry.protocols.includes(protocol)) entry.protocols.push(protocol);
    };

    const [locations] = await Promise.all([
        ssdpLocations(targets, 3500),
        pool(targets, async (address) => {
            const [cast, rokuOpen, android] = await Promise.all([
                portOpen(address, CAST_SETUP_PORT),
                portOpen(address, ROKU_PORT),
                portOpen(address, ANDROID_TV_PORT)
            ]);
            if (cast) {
                const info = parseEurekaInfo((await fetchText(`http://${address}:${CAST_SETUP_PORT}/setup/eureka_info?params=name,device_info`)) ?? "");
                if (info) {
                    const entry = unit(address);
                    add(entry, "cast");
                    entry.name = entry.name || info.name;
                    entry.model = entry.model || info.model;
                    entry.manufacturer = entry.manufacturer || info.manufacturer;
                }
            }
            if (rokuOpen) {
                const info = parseDeviceInfo((await fetchText(`http://${address}:${ROKU_PORT}/query/device-info`)) ?? "");
                if (info) {
                    const entry = unit(address);
                    add(entry, "roku");
                    entry.name = info.name;
                    entry.model = info.model;
                    entry.manufacturer = info.vendor || entry.manufacturer;
                }
            }
            if (android) add(unit(address), "androidtv");
        })
    ]);

    await pool([...locations.entries()], async ([address, location]) => {
        // A description on another host than the one that answered is not
        // ours to fetch: it would turn a LAN device into a request relay.
        try {
            if (new URL(location).hostname !== address || !isPrivateIp(address)) return;
        } catch {
            return;
        }
        const xml = await fetchText(location);
        const renderer = xml ? rendererFromDescription(xml, location) : null;
        if (!renderer) return;
        const entry = unit(address);
        add(entry, "dlna");
        entry.renderer = renderer;
        entry.name = entry.name || renderer.name;
        entry.model = entry.model || renderer.model;
        entry.manufacturer = entry.manufacturer || renderer.manufacturer;
    });

    // An Android TV remote port with nothing else to name it is still a TV.
    return [...units.values()]
        .map((entry) => ({ ...entry, name: entry.name || entry.model || entry.address }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

let cache: { at: number; units: TvUnit[] } | null = null;
let inflight: Promise<TvUnit[]> | null = null;

/** Every unit found, answered from a minute-old scan unless `fresh`. One scan
 *  at a time however many callers ask. */
export async function discoverUnits(fresh = false): Promise<TvUnit[]> {
    if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.units;
    inflight ??= discoverNow()
        .then((units) => {
            cache = { at: Date.now(), units };
            return units;
        })
        .finally(() => {
            inflight = null;
        });
    return inflight;
}

/** What one address answers as right now, never from the minute-old scan: how a
 *  TV that was just woken is waited for without sweeping every network. */
export async function discoverAt(address: string): Promise<TvUnit | null> {
    if (!isPrivateIp(address)) return null;
    const found = (await scan(new Map([[address, null]]))).find((unit) => unit.address === address);
    // The list is read from the cache next: it should not still call it asleep.
    if (found && cache) cache.units = [...cache.units.filter((unit) => unit.address !== address), found];
    return found ?? null;
}

/** One address, as a unit, for a device the reader typed rather than found. */
export async function unitAt(address: string): Promise<TvUnit | null> {
    if (!isPrivateIp(address)) return null;
    return (await discoverUnits()).find((unit) => unit.address === address) ?? null;
}
