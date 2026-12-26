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
import {
    legSpecs,
    legsWaitingForPort,
    networkCidr,
    readPortHosts,
    serverPortByMac,
    type LegSpec
} from "./legs";

export { networkCidr };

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
    networkLegs(): Promise<{
        mac: string | null;
        legs?: ReadonlyArray<{ vlan: number; address: string; prefix: number }>;
    } | null>;
}

/**
 * Writes the edge route that holds devices on these legs' networks to the
 * dashboard (`leg-edge.ts`). False when it could not be written.
 */
async function publishRoute(legs: readonly LegSpec[]): Promise<boolean> {
    const networks = legs.flatMap((leg) => {
        const cidr = leg.edge ? networkCidr(leg.address, leg.prefix) : null;
        return cidr ? [cidr] : [];
    });
    try {
        const { syncLegRoute } = await import("./leg-edge");
        await syncLegRoute([...new Set(networks)].sort());
        return true;
    } catch (error) {
        console.error("polaris: publishing the isolated networks' route failed:", error);
        return false;
    }
}

/**
 * Sends the daemon its legs with the edge route in place first: the route covers
 * the old doors and the new ones until the daemon has taken the set, and where it
 * cannot be written no https door is asked for, so none opens onto the whole edge.
 */
async function sendLegs(
    client: LegsDaemon,
    wanted: readonly LegSpec[],
    held: readonly LegSpec[]
): Promise<{ answer: unknown; routed: boolean }> {
    const routed = await publishRoute([...wanted, ...held]);
    const answer = await client.setNetworkLegs(
        routed ? wanted : wanted.map(({ edge: _edge, ...leg }) => leg)
    );
    const taken = !(typeof answer === "object" && answer !== null && "update" in answer);
    if (routed && taken && held.length > 0) await publishRoute(wanted);
    return { answer, routed };
}

/** Brings the host's legs to those of `plan`; says what could not be done. */
export async function applyLegs(
    plan: Pick<NetworkPlan, "networks" | "serverPort">,
    previous: Pick<NetworkPlan, "networks" | "serverPort">,
    daemon?: LegsDaemon
): Promise<LegResult> {
    const wanted = legSpecs(plan);
    const waiting = legsWaitingForPort(plan);
    const held = legSpecs(previous);
    if (wanted.length === 0 && held.length === 0)
        return waiting.length
            ? { state: "needsPort", detail: waiting.join(", ") }
            : { state: "none", detail: "" };
    try {
        // Made here, not as the default, so a client that cannot even be built
        // is a failed join rather than a failed apply of a plan already on the router.
        const client = daemon ?? new HostdClient();
        if ((await client.health().catch(() => null)) === null)
            return { state: "limited", detail: "" };
        const { answer, routed } = await sendLegs(client, wanted, held);
        if (typeof answer === "object" && answer !== null && "update" in answer)
            return { state: "update", detail: "" };
        if (!routed) return { state: "failed", detail: "" };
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

/** A router client, as much of it as a neighbor entry needs. */
export interface KnownClient {
    readonly mac: string;
    readonly ip: string | null;
    readonly online: boolean;
}

/** The entries for the clients that are on a leg's network: one per address,
 *  an online client winning over one the router only remembers. */
export function legNeighbors(
    clients: readonly KnownClient[],
    networks: readonly Pick<LegNetwork, "network">[]
): Array<{ address: string; mac: string }> {
    const onLeg = (ip: string) =>
        networks.some((one) => networkCidr(ip, Number(one.network.split("/")[1])) === one.network);
    const byAddress = new Map<string, string>();
    for (const client of [...clients].sort((a, b) => Number(a.online) - Number(b.online)))
        if (client.ip && client.mac && onLeg(client.ip))
            byAddress.set(client.ip, client.mac.toLowerCase());
    return [...byAddress].slice(-256).map(([address, mac]) => ({ address, mac }));
}

/** At most this often, whoever asks. */
const NEIGHBORS_EVERY_MS = 5_000;
let neighbors: { at: number; done: Promise<void> } | null = null;

/**
 * Lets the host reach devices on its legs that miss broadcast ARP (many Wi-Fi
 * modules sleep through it): the router knows their MAC, so the host is told it
 * instead of asking the network. Called before anything local is dialed or
 * scanned. Never throws; nothing where there is no leg, router or daemon.
 */
export function keepLegNeighbors(): Promise<void> {
    if (neighbors && Date.now() - neighbors.at < NEIGHBORS_EVERY_MS) return neighbors.done;
    const done = (async () => {
        const networks = await legNetworks();
        if (networks.length === 0) return;
        const [{ storedEquipment }, { readClients }, { withinWait }] = await Promise.all([
            import("./service"),
            import("./clients/service"),
            import("./clients/table")
        ]);
        const routers = (await storedEquipment()).filter((one) => one.kind === "routeros");
        const lists = await Promise.all(
            routers.map((one) => withinWait(readClients(one.id).then((held) => held.clients)))
        );
        const entries = legNeighbors(
            lists.flatMap((list) => list ?? []),
            networks
        );
        if (entries.length > 0) await new HostdClient().setLegNeighbors(entries);
    })().catch((error) => {
        console.error("polaris: telling the host the legs' devices failed:", error);
    });
    neighbors = { at: Date.now(), done };
    return done;
}

/**
 * Re-publishes the isolated networks' edge route on start and, when a stored leg
 * has a door in (a guest portal, or https to the server), re-sends the legs, so a
 * host daemon that learned to open it after the plan was applied does so with the
 * update, without another Apply. A leg the daemon holds that no stored plan
 * accounts for (its router was removed) stays covered by the route while it is
 * held. Best effort and idempotent: the daemon changes only what differs.
 */
export async function syncLegDoors(daemon?: LegsDaemon): Promise<void> {
    try {
        const client = daemon ?? new HostdClient();
        // No daemon, no doors to change: the route on disk stays as it was.
        if ((await client.health().catch(() => null)) === null) return;
        const legs = await storedLegs();
        const report = await client.networkLegs().catch(() => null);
        const orphans = (report?.legs ?? [])
            .filter((held) => !legs.some((leg) => leg.vlan === held.vlan))
            .map(({ vlan, address, prefix }) => ({ vlan, address, prefix, edge: true as const }));
        if (!legs.some((leg) => leg.portal || leg.edge)) {
            await publishRoute(orphans);
            return;
        }
        await sendLegs(client, legs, orphans);
    } catch (error) {
        console.error("polaris: re-sending the networks' legs failed:", error);
    }
}
