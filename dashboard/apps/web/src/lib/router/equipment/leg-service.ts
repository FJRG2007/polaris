/**
 * Legs on the host: after a network plan reaches the router, the host daemon is
 * asked to hold the matching VLAN subinterfaces so Polaris sits on those networks.
 *
 * Without the daemon (the limited edition) or with one that predates the call,
 * nothing is changed and the outcome says which, so the screen can offer the
 * update instead of asking for a command.
 *
 * Server-only.
 */

import type { RouterOs } from "./routeros";
import type { NetworkPlan } from "./networks";
import { HostdClient } from "@polaris/hostd-client";
import { legSpecs, legsWaitingForPort, readPortHosts, serverPortByMac, type LegSpec } from "./legs";

export type LegOutcome = "none" | "applied" | "limited" | "update" | "failed" | "needsPort";

export interface LegResult {
    readonly state: LegOutcome;
    /** Networks that wait for the server's port (`needsPort`). */
    readonly detail: string;
}

/** The slice of the daemon client this needs, so a test can stand in. */
export interface LegsDaemon {
    health(): Promise<unknown | null>;
    setNetworkLegs(legs: readonly LegSpec[]): Promise<unknown>;
    networkLegs(): Promise<{ mac: string | null } | null>;
}

/** Brings the host's legs to those of `plan`; says what could not be done. */
export async function applyLegs(
    plan: Pick<NetworkPlan, "networks" | "serverPort">,
    previous: Pick<NetworkPlan, "networks" | "serverPort">,
    daemon?: LegsDaemon
): Promise<LegResult> {
    const wanted = legSpecs(plan);
    const waiting = legsWaitingForPort(plan);
    if (wanted.length === 0 && legSpecs(previous).length === 0)
        return waiting.length
            ? { state: "needsPort", detail: waiting.join(", ") }
            : { state: "none", detail: "" };
    try {
        // Made here, not as the default, so a client that cannot even be built
        // is a failed join rather than a failed apply of a plan already on the router.
        const client = daemon ?? new HostdClient();
        if ((await client.health().catch(() => null)) === null)
            return { state: "limited", detail: "" };
        const answer = await client.setNetworkLegs(wanted);
        if (typeof answer === "object" && answer !== null && "update" in answer)
            return { state: "update", detail: "" };
        return waiting.length
            ? { state: "needsPort", detail: waiting.join(", ") }
            : { state: "applied", detail: "" };
    } catch (error) {
        // The daemon's sentence names the host's interfaces: kept in the log, not on screen.
        console.error("polaris: the host could not join the networks:", error);
        return { state: "failed", detail: "" };
    }
}

export interface ServerPortGuess {
    /** The router port the server sits behind, when the bridge's host table shows it. */
    readonly port: string | null;
    /** Whether the host daemon could be asked at all. */
    readonly state: "ok" | "limited" | "update";
}

/** Finds the server's port by the MAC of its LAN interface, as the router learned it. */
export async function detectServerPort(
    router: Pick<RouterOs, "list">,
    lines: readonly string[] = [],
    daemon: LegsDaemon = new HostdClient()
): Promise<ServerPortGuess> {
    if ((await daemon.health().catch(() => null)) === null) return { port: null, state: "limited" };
    const report = await daemon.networkLegs().catch(() => null);
    if (report === null) return { port: null, state: "update" };
    if (!report.mac) return { port: null, state: "ok" };
    const hosts = await readPortHosts(router, lines);
    return { port: serverPortByMac(hosts, report.mac), state: "ok" };
}

/**
 * What answered a discovery probe sent out of the legs, or nothing when there
 * are none, no daemon, or one too old: discovery on the server's own network
 * is unaffected either way.
 */
export async function probeLegs(
    message: string,
    windowMs?: number
): Promise<Array<{ from: string; leg: string; body: string }>> {
    try {
        return (await new HostdClient().probeNetworkLegs(message, windowMs)) ?? [];
    } catch {
        return [];
    }
}

/** A network the host holds a leg on: its CIDR, the host's own address on it,
 *  its VLAN, and the name it was given on the router's screen (null where no
 *  stored plan names it). */
export interface LegNetwork {
    readonly network: string;
    readonly address: string;
    readonly vlan: number;
    readonly name: string | null;
}

/** The network an address and prefix sit on, written as a CIDR, or null for anything not IPv4. */
export function networkCidr(address: string, prefix: number): string | null {
    const octets = address.split(".").map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((octet) => !(octet >= 0 && octet <= 255))) return null;
    if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32) return null;
    const value = ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
    const mask = ~((1 << (32 - prefix)) - 1) >>> 0;
    const base = (value & mask) >>> 0;
    return `${[base >>> 24, (base >>> 16) & 255, (base >>> 8) & 255, base & 255].join(".")}/${prefix}`;
}

/** The names the stored router plans give their networks, keyed by VLAN and CIDR. */
async function plannedNames(): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    try {
        const [{ storedEquipment }, { storedPlan }] = await Promise.all([
            import("./service"),
            import("./network-service")
        ]);
        const routers = (await storedEquipment()).filter((one) => one.kind === "routeros");
        for (const plan of await Promise.all(routers.map((one) => storedPlan(one.id)))) {
            for (const network of plan.networks) {
                const [base, bits] = network.cidr.split("/");
                const cidr = networkCidr(base ?? "", Number(bits));
                if (cidr) names.set(`${network.vlan} ${cidr}`, network.name);
            }
        }
    } catch {
        // A plan that cannot be read leaves the leg named by its VLAN alone.
    }
    return names;
}

/**
 * The networks the host holds a leg on, for a scan that has to look through
 * each of them: a datagram to one address of a leg gets out through the host
 * the way one to the LAN does, where a broadcast from the container cannot.
 * Nothing where there are none, no daemon, or one too old.
 */
export async function legNetworks(): Promise<LegNetwork[]> {
    try {
        const report = await new HostdClient().networkLegs();
        const legs = (report?.legs ?? []).flatMap((leg) => {
            const network = networkCidr(leg.address, leg.prefix);
            return network ? [{ network, address: leg.address, vlan: leg.vlan }] : [];
        });
        if (legs.length === 0) return [];
        const names = await plannedNames();
        return legs.map((leg) => ({
            ...leg,
            name: names.get(`${leg.vlan} ${leg.network}`) ?? null
        }));
    } catch {
        return [];
    }
}

/** The legs of every router Polaris manages, as its stored plan asks for them. */
async function storedLegs(): Promise<LegSpec[]> {
    const [{ storedEquipment }, { storedPlan }] = await Promise.all([
        import("./service"),
        import("./network-service")
    ]);
    const routers = (await storedEquipment()).filter((one) => one.kind === "routeros");
    const plans = await Promise.all(routers.map((one) => storedPlan(one.id)));
    return plans.flatMap((plan) => legSpecs(plan));
}

/** The server's addresses on the networks whose devices may reach it over https. */
export async function edgeLegAddresses(): Promise<string[]> {
    const legs = await storedLegs();
    return [...new Set(legs.filter((leg) => leg.edge).map((leg) => leg.address))].sort();
}

/**
 * Re-sends the stored routers' legs on start when one of them has a door in (a
 * guest portal, or https to the server), so a host daemon that learned to open
 * it after the plan was applied does so with the update, without another Apply.
 * Best effort and idempotent: the daemon changes only what differs.
 */
export async function syncLegDoors(daemon?: LegsDaemon): Promise<void> {
    try {
        const legs = await storedLegs();
        if (!legs.some((leg) => leg.portal || leg.edge)) return;
        const client = daemon ?? new HostdClient();
        if ((await client.health().catch(() => null)) === null) return;
        await client.setNetworkLegs(legs);
    } catch (error) {
        console.error("polaris: re-sending the networks' legs failed:", error);
    }
}
