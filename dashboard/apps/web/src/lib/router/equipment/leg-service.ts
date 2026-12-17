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
