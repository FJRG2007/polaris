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
import { legSpecs, serverPortByMac, type LegSpec } from "./legs";

export type LegOutcome = "none" | "applied" | "limited" | "update" | "failed";

export interface LegResult {
    readonly state: LegOutcome;
    /** The daemon's own sentence for a refusal. */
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
    plan: Pick<NetworkPlan, "networks">,
    previous: Pick<NetworkPlan, "networks">,
    daemon: LegsDaemon = new HostdClient()
): Promise<LegResult> {
    const wanted = legSpecs(plan);
    if (wanted.length === 0 && legSpecs(previous).length === 0)
        return { state: "none", detail: "" };
    try {
        if ((await daemon.health().catch(() => null)) === null)
            return { state: "limited", detail: "" };
        const answer = await daemon.setNetworkLegs(wanted);
        if (typeof answer === "object" && answer !== null && "update" in answer)
            return { state: "update", detail: "" };
        return { state: "applied", detail: "" };
    } catch (error) {
        return { state: "failed", detail: error instanceof Error ? error.message : "" };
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
    daemon: LegsDaemon = new HostdClient()
): Promise<ServerPortGuess> {
    if ((await daemon.health().catch(() => null)) === null) return { port: null, state: "limited" };
    const report = await daemon.networkLegs().catch(() => null);
    if (report === null) return { port: null, state: "update" };
    if (!report.mac) return { port: null, state: "ok" };
    const hosts = await router.list("/interface/bridge/host");
    return { port: serverPortByMac(hosts, report.mac), state: "ok" };
}
