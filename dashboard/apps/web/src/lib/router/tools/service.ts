/**
 * A RouterOS router's diagnostic tools, run from the router itself: ping,
 * traceroute, torch, interface traffic, Wake on LAN, and the router's graphing.
 * Every call goes through the same `RouterOs` client the rest of the Router app
 * uses. Each one is bounded by `shapes.ts` to finish inside the transport's 15
 * seconds, so none is a job: a run is one request and its answer is the result.
 */

import * as parse from "./parse";
import * as shapes from "./shapes";
import * as service from "../equipment/service";
import type { Transport } from "../equipment/transport";
import { PRIVATE_RANGES } from "../equipment/clients/shapes";
import { readClients } from "../equipment/clients/service";
import type { RouterOs, RosRecord } from "../equipment/routeros";

interface Options {
    readonly transport?: Transport;
}

async function routerFor(routerId: string, options: Options): Promise<RouterOs> {
    return service.routerOf(await service.findRouter(routerId), options.transport);
}

function recordsOf(reply: unknown): RosRecord[] {
    const list = Array.isArray(reply) ? reply : [reply];
    return list.filter(
        (one): one is RosRecord => typeof one === "object" && one !== null && !Array.isArray(one)
    );
}

/** Where a probe leaves from, as the router's own fields. */
export function sourceFields(source: shapes.ProbeSource): Record<string, string> {
    if (source.kind === "interface") return { interface: source.name };
    if (source.kind === "address") return { "src-address": source.address };
    return {};
}

/* ---------------------------------------------------------------- sources */

export interface ProbeSources {
    readonly interfaces: readonly { name: string; type: string; running: boolean }[];
    readonly addresses: readonly { address: string; interface: string }[];
}

/** What a probe can leave from: the router's interfaces and the addresses on them. */
export async function readSources(routerId: string, options: Options = {}): Promise<ProbeSources> {
    const router = await routerFor(routerId, options);
    const [interfaces, addresses] = await Promise.all([
        router.list("/interface", ["name", "type", "running", "disabled"]),
        router.list("/ip/address", ["address", "interface", "disabled"])
    ]);
    return {
        interfaces: interfaces
            .filter((one) => one.name && one.disabled !== "true")
            .map((one) => ({
                name: one.name!,
                type: one.type ?? "",
                running: one.running === "true"
            })),
        addresses: addresses
            .filter((one) => one.address && one.disabled !== "true")
            .map((one) => ({
                address: one.address!.split("/")[0]!,
                interface: one.interface ?? ""
            }))
    };
}

/* ------------------------------------------------------------ ping, trace */

export async function runPing(input: unknown, options: Options = {}): Promise<parse.PingResult> {
    const request = shapes.pingSchema.parse(input);
    const router = await routerFor(request.routerId, options);
    const reply = await router.command("/tool/ping", {
        address: request.target,
        count: String(request.count),
        ...sourceFields(request.source)
    });
    return parse.readPing(recordsOf(reply));
}

export async function runTraceroute(
    input: unknown,
    options: Options = {}
): Promise<parse.TraceHop[]> {
    const request = shapes.tracerouteSchema.parse(input);
    const router = await routerFor(request.routerId, options);
    const reply = await router.command("/tool/traceroute", {
        address: request.target,
        count: String(request.count),
        "max-hops": String(request.maxHops),
        timeout: `${request.timeoutMs}ms`,
        ...sourceFields(request.source)
    });
    return parse.readTraceroute(recordsOf(reply));
}

/* ------------------------------------------------------------------ torch */

/** Address to the name Polaris shows for the device that holds it. */
export async function clientNames(routerId: string): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    try {
        const held = await readClients(routerId);
        for (const one of held.clients)
            if (one.name) for (const ip of [...one.ips, ...one.ip6]) names.set(ip, one.name);
    } catch {
        // Torch still lists addresses when the client list cannot be read.
    }
    return names;
}

export async function runTorch(
    input: unknown,
    options: Options & { names?: ReadonlyMap<string, string> } = {}
): Promise<parse.TorchRow[]> {
    const request = shapes.torchSchema.parse(input);
    const router = await routerFor(request.routerId, options);
    const [reply, names] = await Promise.all([
        router.command("/tool/torch", {
            interface: request.interface,
            duration: `${request.seconds}s`,
            "src-address": "0.0.0.0/0",
            "dst-address": "0.0.0.0/0",
            "ip-protocol": "any"
        }),
        options.names ?? clientNames(request.routerId)
    ]);
    return parse.readTorch(recordsOf(reply), names);
}

/* ---------------------------------------------------------------- traffic */

/** One reading of every named interface's rate: the screen asks again while it is open. */
export async function readTraffic(
    input: unknown,
    options: Options = {}
): Promise<parse.InterfaceTraffic[]> {
    const request = shapes.trafficSchema.parse(input);
    const router = await routerFor(request.routerId, options);
    const reply = await router.command("/interface/monitor-traffic", {
        interface: request.interfaces.join(","),
        once: ""
    });
    return parse.readTraffic(recordsOf(reply));
}

/* --------------------------------------------------------------- graphing */

export interface GraphingState {
    readonly enabled: boolean;
    readonly interfaces: readonly string[];
}

/** The router's graphing is on when at least one of its entries is. */
export async function readGraphing(
    routerId: string,
    options: Options = {}
): Promise<GraphingState> {
    const router = await routerFor(routerId, options);
    const interfaces = parse.graphedInterfaces(await router.list("/tool/graphing/interface"));
    return { enabled: interfaces.length > 0, interfaces };
}

/**
 * Turns the router's graphing on for every interface, unless it already is. Its
 * graphs page is readable from the private ranges only, never from the internet.
 */
export async function enableGraphing(
    routerId: string,
    options: Options = {}
): Promise<GraphingState> {
    const router = await routerFor(routerId, options);
    const now = await readGraphing(routerId, options);
    if (!now.enabled)
        for (const range of PRIVATE_RANGES)
            await router.add("/tool/graphing/interface", {
                interface: "all",
                "allow-address": range,
                "store-on-disk": "no"
            });
    return readGraphing(routerId, options);
}

/* ----------------------------------------------------------- wake on LAN */

/** Sends a magic packet out of one of the router's interfaces. */
export async function wakeDevice(input: unknown, options: Options = {}): Promise<void> {
    const request = shapes.wakeSchema.parse(input);
    const router = await routerFor(request.routerId, options);
    await router.command("/tool/wol", { mac: request.mac, interface: request.interface });
}
