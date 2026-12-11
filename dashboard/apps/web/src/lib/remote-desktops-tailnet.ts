/**
 * The tailnet connector behind a Tailscale (or Headscale) network path: one
 * container per path, started through the host daemon, that the desktop gateway
 * dials the computer through.
 *
 * It is the shape Tailscale documents for a program that cannot load a VPN
 * itself (userspace networking: `tailscaled --tun=userspace-networking
 * --socks5-server`), run from the official image the way Admin > Domains runs
 * its own component (`lib/tailscale`). What is particular here is who can reach
 * it. The SOCKS5 proxy has no sign-in, so the container is on two private
 * networks and nothing else:
 *
 * - a sealed one (`polaris-net-i...`), created `--internal` by the daemon, which
 *   only the dashboard and the desktop gateway are attached to (the daemon's
 *   `sealed_joiners`). That is where either gateway reaches the proxy, by the
 *   service's name;
 * - a names one (`polaris-net-p...`), which the daemon never attaches Polaris's
 *   own containers to, so the connector is alone on it. That is its way out to
 *   the coordination server and the relays.
 *
 * So the tailnet is reachable from the dashboard and the desktop gateway and from
 * no other container on the machine - never from the shared network every app
 * joins. The same layout
 * a restricted Code session uses for its egress proxy (`agents/session-container`).
 *
 * Signing in is an auth key saved with the path, or the login link the
 * connector prints, read back from its status (`tailscale status --json`) and
 * shown to whoever manages the path - never a command.
 *
 * Only the full edition has a daemon to start it, and only a daemon that makes
 * sealed networks can keep it private (`tailnetSupport`). Anything less leaves
 * the kind switched off with the sentence that says why.
 *
 * Server-only.
 */

import { z } from "zod";
import { getCapabilities } from "@polaris/config";
import { HostdPorts } from "@/lib/deploy/ports-hostd";
import { shortHash, type ComposeSpec, type ComposePullPolicy } from "@polaris/deploy";
import { parseStatus } from "@/lib/tailscale/tailscale-model";

/** The same check the path form makes (`model/networks.ts`), kept beside the one place the value becomes an argument. */
const LOGIN_SERVER =
    /^https:\/\/[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?(?:\/[A-Za-z0-9._~\/-]*)?$/;

const IMAGE = "tailscale/tailscale:stable";
const STATE_VOLUME = "state";
const STATE_DIR = "/var/lib/tailscale";
/** The port the connector's SOCKS5 proxy listens on, on its sealed network. */
export const CONNECTOR_SOCKS_PORT = 1055;

/** Whether this Polaris can run a connector, or why not. */
export type TailnetSupport = "ready" | "limited" | "update";

/**
 * `ready` in the full edition beside a daemon that makes sealed networks;
 * `limited` with no daemon at all; `update` beside one too old to keep the
 * connector off the shared network. Pure over the capabilities.
 */
export function tailnetSupportOf(capabilities: {
    deploy: boolean;
    privateNetworks: boolean;
    sealedNetworks?: boolean;
}): TailnetSupport {
    if (!capabilities.deploy) return "limited";
    if (!capabilities.privateNetworks || !capabilities.sealedNetworks) return "update";
    return "ready";
}

export function tailnetSupport(): TailnetSupport {
    return tailnetSupportOf(getCapabilities());
}

/** The container, its project and its two networks, all derived from the path's id. Pure. */
export function connectorNames(pathId: string): {
    project: string;
    service: string;
    sealed: string;
    egress: string;
} {
    const hash = shortHash(`remote-desktops-path:${pathId}`, 10);
    return {
        project: `polaris-rdnet-${hash}`,
        service: `polaris-rdnet-${hash}`,
        sealed: `polaris-net-i${shortHash(`rdnet-sealed:${pathId}`, 10)}`,
        egress: `polaris-net-p${shortHash(`rdnet-egress:${pathId}`, 10)}`
    };
}

/** What a connector is started with. The auth key is optional: without one it prints a login link. */
export interface ConnectorSettings {
    /** A Headscale (or other control server) address; null is Tailscale's own. */
    readonly loginServer: string | null;
    readonly authKey: string | null;
    /** The machine name it takes on the tailnet. */
    readonly hostname: string;
}

/** A tailnet machine name from a path's name: lowercase letters, digits and dashes. Pure. */
export function connectorHostname(name: string): string {
    const slug = name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
        .replace(/-+$/g, "");
    return slug ? `polaris-${slug}` : "polaris-desktops";
}

/**
 * The compose spec of one path's connector. Pure, and exported for the test that
 * pins what matters: no published port, userspace with no device or capability,
 * and on the two private networks only.
 */
export function connectorSpec(
    pathId: string,
    settings: ConnectorSettings,
    pull: ComposePullPolicy = "always"
): ComposeSpec {
    // Checked again here, where it becomes an argument: a stored value that
    // could split into a second flag never reaches `tailscale up`.
    if (settings.loginServer !== null && !LOGIN_SERVER.test(settings.loginServer))
        throw new Error("invalid control server address");
    const names = connectorNames(pathId);
    const up = ["--accept-routes"];
    if (settings.loginServer) up.push(`--login-server=${settings.loginServer}`);
    const env: Record<string, string> = {
        TS_USERSPACE: "true",
        TS_STATE_DIR: STATE_DIR,
        TS_HOSTNAME: settings.hostname,
        TS_SOCKS5_SERVER: `:${CONNECTOR_SOCKS_PORT}`,
        // Signed in once; a restart, a reboot or an update keeps the node and
        // does not spend a one-off key again.
        TS_AUTH_ONCE: "true",
        TS_EXTRA_ARGS: up.join(" ")
    };
    if (settings.authKey) env.TS_AUTHKEY = settings.authKey;
    return {
        project: names.project,
        services: [
            {
                name: names.service,
                image: IMAGE,
                pullPolicy: pull,
                env,
                ports: [],
                volumes: [{ source: STATE_VOLUME, target: STATE_DIR, kind: "volume" }],
                labels: {},
                networks: [names.sealed, names.egress],
                restart: "unless-stopped",
                cpus: 0.5,
                memoryMb: 256
            }
        ],
        volumes: [STATE_VOLUME],
        networks: [names.sealed, names.egress]
    };
}

/** Where a connector stands, as the Networks screen says it. */
export type ConnectorState =
    | "off"
    | "starting"
    | "needs-login"
    | "needs-approval"
    | "connected"
    | "stopped"
    | "limited"
    | "update";

export interface ConnectorStatus {
    readonly state: ConnectorState;
    /** Only while it waits for a sign-in, and only for whoever manages the path. */
    readonly loginUrl: string | null;
    /** Its machine name on the tailnet once connected. */
    readonly host: string | null;
    readonly tailnet: string | null;
    readonly peers: number | null;
}

const authUrlSchema = z
    .object({ BackendState: z.string().optional(), AuthURL: z.string().optional() })
    .passthrough();

/**
 * The login link in a status, for Tailscale's own servers or the path's control
 * server. Only an https address on the expected host is ever handed on, since
 * it is shown as a link. Pure.
 */
export function connectorLoginUrl(raw: string, loginServer: string | null): string | null {
    let json: unknown;
    try {
        json = JSON.parse(raw.slice(raw.indexOf("{")));
    } catch {
        return null;
    }
    const parsed = authUrlSchema.safeParse(json);
    const url = parsed.success ? parsed.data.AuthURL : undefined;
    if (!url) return null;
    let address: URL;
    try {
        address = new URL(url);
    } catch {
        return null;
    }
    const expected = loginServer ? new URL(loginServer).host : "login.tailscale.com";
    return address.protocol === "https:" && address.host === expected ? address.toString() : null;
}

/**
 * A status's state, told apart from the shared reading in one place: a machine
 * that is signed in but waits for an admin to approve it on the tailnet
 * (NeedsMachineAuth) is not "waiting for sign-in" - the sign-in is done, and
 * saying otherwise sends the reader back to a link that does nothing. Pure.
 */
export function connectorStateOf(raw: string, parsed: ConnectorState): ConnectorState {
    if (parsed !== "needs-login") return parsed;
    let json: unknown;
    try {
        json = JSON.parse(raw.slice(raw.indexOf("{")));
    } catch {
        return parsed;
    }
    const status = authUrlSchema.safeParse(json);
    return status.success && status.data.BackendState === "NeedsMachineAuth"
        ? "needs-approval"
        : parsed;
}

/**
 * Start (or restart with new settings) a path's connector. Idempotent. `missing`
 * keeps the image it already has, so one that is running is not recreated.
 */
export async function startConnector(
    pathId: string,
    settings: ConnectorSettings,
    pull: ComposePullPolicy = "always"
): Promise<void> {
    const ports = new HostdPorts();
    try {
        await ports.composeUp(connectorSpec(pathId, settings, pull));
    } finally {
        await ports.dispose();
    }
}

/** Where a path's connector stands. Never throws: a daemon that cannot be asked reads as off. */
export async function connectorStatus(
    pathId: string,
    loginServer: string | null
): Promise<ConnectorStatus> {
    const blank = { loginUrl: null, host: null, tailnet: null, peers: 0 };
    const support = tailnetSupport();
    if (support !== "ready") return { state: support, ...blank };
    const { service } = connectorNames(pathId);
    const ports = new HostdPorts();
    try {
        const state = await ports.containerState(service).catch(() => "gone" as const);
        if (state === "gone") return { state: "off", ...blank };
        if (state === "stopped") return { state: "stopped", ...blank };
        // Without the peer list: the host daemon caps a command's output at 16 KiB,
        // and on a tailnet with many machines the full list ran past it, which cut
        // the JSON and read a connected connector as still starting.
        const result = await ports
            .runIn(service, ["tailscale", "status", "--json", "--peers=false"])
            .catch(() => ({ code: 1, output: "" }));
        const status = parseStatus(result.output);
        const reading = connectorStateOf(result.output, status.state);
        return {
            state: reading,
            loginUrl:
                reading === "needs-login" ? connectorLoginUrl(result.output, loginServer) : null,
            host: status.host,
            tailnet: status.tailnet,
            peers: null
        };
    } finally {
        await ports.dispose();
    }
}

/**
 * Take a path's connector down: signed out of the tailnet first, so the machine
 * leaves it rather than lingering there offline, then the container removed.
 * Its state volume is left (volumes are data, listed under Volumes) with no
 * sign-in in it.
 */
export async function removeConnector(pathId: string): Promise<void> {
    const { project, service } = connectorNames(pathId);
    const ports = new HostdPorts();
    try {
        if ((await ports.containerState(service).catch(() => "gone")) === "running") {
            await ports.runIn(service, ["tailscale", "logout"]).catch(() => undefined);
        }
        await ports.composeDown(project).catch(() => undefined);
    } finally {
        await ports.dispose();
    }
}
