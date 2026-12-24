/**
 * The connector of a tunnel-mode site: the program that runs next to the origin and
 * dials out to Polaris. It is the existing port-share engine (`polaris-tunnel`, the same
 * userspace WireGuard a `polaris share` uses), so there is one tunnel implementation and
 * one key model. Everything here is pure: the install commands, the reading of its
 * status and the edge address are rendered from values, so each can be asserted in a
 * test without a container or a network.
 */

import { SHARE_TUNNEL_PORT, renderShareLocalConfig } from "@polaris/core";
import { CONNECTOR_PLATFORMS, type ConnectorPlatform } from "./protected-site";
import { CONFIG_DIR, HELPER_IMAGE, HANDSHAKE_FRESH_SECONDS, WIREGUARD_IMAGE, endNames } from "@/lib/deploy/wireguard/tunnel-config";

/** The engine version the install commands pin, read from the image tag. */
export const CONNECTOR_VERSION: string = /-(\d+\.\d+\.\d+)$/.exec(WIREGUARD_IMAGE)?.[1] ?? "unknown";

export { CONNECTOR_PLATFORMS, type ConnectorPlatform };

/** The name of the connector's container and volume on the origin's machine. */
export function connectorName(shareId: string): string {
    return `polaris-connector-${endNames(shareId, "nat").helper.slice("wg-nat-".length)}`;
}

/** The host and port the edge dials for a site's tunnel: the public end's helper
 *  container, which owns the network namespace the tunnel listens in. */
export function tunnelDial(shareId: string): { host: string; port: number } {
    return { host: endNames(shareId, "public").helper, port: SHARE_TUNNEL_PORT };
}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0)$/i;

/** Whether an origin host is the machine the connector itself runs on. */
export function isLoopbackHost(host: string): boolean {
    return LOOPBACK.test(host);
}

export interface ConnectorInput {
    readonly shareId: string;
    /** The connector's private key and the public end's public key. */
    readonly privateKey: string;
    readonly serverPublicKey: string;
    /** The public end's `host:port`, where the connector dials. */
    readonly endpoint: string;
    readonly origin: { readonly host: string; readonly port: number };
}

/**
 * The connector's config for one platform. On Linux the container joins the host's
 * network, so `localhost` is the origin as it is. Docker Desktop (macOS, Windows) runs
 * containers in a VM where `localhost` is the container itself, so a loopback origin is
 * reached through Docker's `host.docker.internal` there.
 */
export function connectorConfig(input: ConnectorInput, platform: ConnectorPlatform): string {
    const viaGateway = platform !== "linux" && isLoopbackHost(input.origin.host);
    return renderShareLocalConfig({
        privateKey: input.privateKey,
        serverPublicKey: input.serverPublicKey,
        endpoint: input.endpoint,
        protocol: "http",
        localPort: input.origin.port,
        targetHost: viaGateway ? "host.docker.internal" : input.origin.host
    });
}

/**
 * The one command to run on the origin's machine.
 *
 * Two steps, because the engine image holds a single static binary and no shell: a
 * throwaway busybox writes the config (it carries the connector's private key, so it is
 * mode 0400 and owned by the engine's user) into a volume, then the engine runs from it
 * and restarts with the machine. The script uses no double quote, so Windows
 * PowerShell passes it to the program unchanged.
 */
export function installCommand(input: ConnectorInput, platform: ConnectorPlatform): string {
    const name = connectorName(input.shareId);
    const config = Buffer.from(connectorConfig(input, platform), "utf8").toString("base64");
    const write = [
        `printf %s $WG_CONFIG | base64 -d > ${CONFIG_DIR}/config`,
        `chown 65532:65532 ${CONFIG_DIR}/config`,
        `chmod 0400 ${CONFIG_DIR}/config`
    ].join(" && ");
    const first = `docker run --rm -e WG_CONFIG=${config} -v ${name}:${CONFIG_DIR} ${HELPER_IMAGE} sh -c '${write}'`;
    const network = platform === "linux" ? " --network host" : "";
    const second = `docker run -d --name ${name} --restart unless-stopped${network} -v ${name}:${CONFIG_DIR} ${WIREGUARD_IMAGE} --config ${CONFIG_DIR}/config`;
    // Windows PowerShell 5.1 has no `&&`.
    return platform === "windows" ? `${first}; if ($?) { ${second} }` : `${first} && ${second}`;
}

/** The command that removes a connector from the origin's machine. */
export function removeCommand(shareId: string): string {
    const name = connectorName(shareId);
    return `docker rm -f ${name} && docker volume rm ${name}`;
}

/* -------------------------------------------------------------------------- */
/* Status                                                                      */
/* -------------------------------------------------------------------------- */

/** What the public end reports about its peer: the last handshake, in unix seconds. */
export interface ConnectorReading {
    readonly lastHandshake: number;
    readonly rxBytes: number;
    readonly txBytes: number;
}

export type ConnectorState = "connected" | "waiting" | "offline" | "unknown";

export interface ConnectorStatus {
    readonly state: ConnectorState;
    /** Epoch ms of the last handshake, or null when none was ever seen. */
    readonly lastSeen: number | null;
    /** The engine version the install command pins - the connector cannot report its
     *  own, so this is the version Polaris told the origin to run. */
    readonly version: string;
    readonly rxBytes: number;
    readonly txBytes: number;
}

/**
 * The connector's state from one reading.
 *
 * A handshake repeats about every two minutes while the peer is up (and each keepalive
 * keeps the mapping open), so one older than `HANDSHAKE_FRESH_SECONDS` means the peer
 * stopped. No handshake at all is "waiting" (never connected), and no reading (the
 * public end could not be queried) is "unknown": it says nothing about the connector.
 */
export function judgeConnector(reading: ConnectorReading | null, nowMs: number): ConnectorStatus {
    if (!reading) {
        return { state: "unknown", lastSeen: null, version: CONNECTOR_VERSION, rxBytes: 0, txBytes: 0 };
    }
    const base = { version: CONNECTOR_VERSION, rxBytes: reading.rxBytes, txBytes: reading.txBytes };
    if (reading.lastHandshake <= 0) return { ...base, state: "waiting", lastSeen: null };
    const age = nowMs / 1000 - reading.lastHandshake;
    return {
        ...base,
        state: age <= HANDSHAKE_FRESH_SECONDS ? "connected" : "offline",
        lastSeen: reading.lastHandshake * 1000
    };
}

/**
 * What the origin's answer through the tunnel says, as a code. Anything below 500 is an
 * answer. 502, 503 and 504 are the edge saying the tunnel did not get one - the
 * connector is down, or the origin refused it - which is its own word on screen
 * (`tunnel:<code>`), since the fix is not the origin's application.
 */
export function judgeTunnelStatus(status: number): string | null {
    if (status < 500) return null;
    return status === 502 || status === 503 || status === 504 ? `tunnel:${status}` : `status:${status}`;
}
