/**
 * What the Remote desktops app needs from the dashboard: a computer's password
 * sealed with the master key and opened again, and the short ticket the
 * desktop gateway (`desktop-gateway.mjs`, in the WebSocket sidecar) admits one
 * session with.
 *
 * The ticket is the gateway's only source of where to connect: the computer's
 * address and port, the person and the session, signed with a key derived from
 * the instance's auth secret (which the sidecar already holds), valid for one
 * minute and spent on first use. The browser carries it, never chooses what is
 * in it.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { createHmac } from "node:crypto";
import { loadEnv } from "@polaris/config";
import * as supportTicket from "@/lib/remote-support/ticket";
import { ensureDesktopGatewayKey } from "@/lib/remote-desktops-gateway-key";
import { managedConnectionOrgs, orgActorFor } from "@/lib/connections/org-scope";
import type { SealedSecret } from "@/lib/calendar-host";
import type { ComposePullPolicy } from "@polaris/deploy";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import type { ConnectorStatus, TailnetSupport } from "@/lib/remote-desktops-tailnet";

/** How long a ticket admits its session for. */
export const DESKTOP_TICKET_MS = 60_000;

/** Where the browser opens each kind of session, on the dashboard's own origin. */
export const DESKTOP_GATEWAY_PATHS = {
    rdp: "/api/deploy/ws/desktop/rdp",
    vnc: "/api/deploy/ws/desktop/vnc"
} as const;

export interface DesktopTicketClaims {
    /** The session row the gateway reports back to. */
    readonly sid: string;
    readonly uid: string;
    /** The computer. */
    readonly cid: string;
    readonly proto: "rdp" | "vnc";
    readonly host: string;
    readonly port: number;
    /** The network path the session travels, whose sign-in the gateway asks for by session. */
    readonly via?: string;
}

/** Same derivation as `ticketKey` in desktop-gateway.mjs; a test holds the two together. */
export function desktopTicketKey(secret: string): Buffer {
    return createHmac("sha256", secret).update("polaris remote-desktop ticket v1").digest();
}

/** A signed ticket for one session, `body.mac`, both base64url. */
export function signDesktopTicket(
    claims: DesktopTicketClaims,
    secret: string,
    now = Date.now()
): string {
    const body = Buffer.from(
        JSON.stringify({ v: 1, ...claims, exp: now + DESKTOP_TICKET_MS }),
        "utf8"
    ).toString("base64url");
    const mac = createHmac("sha256", desktopTicketKey(secret)).update(body).digest("base64url");
    return `${body}.${mac}`;
}

/**
 * The ticket the app hands the browser for a session it has just recorded.
 *
 * Signed with the gateway key on the shared volume, which both gateways accept,
 * so the ticket opens whichever of them the edge routes the session to. The
 * auth secret signs only when there is no volume - a dev run, or a compose file
 * older than the image - and then only the sidecar is there to read it.
 */
export async function mintDesktopTicket(
    claims: DesktopTicketClaims
): Promise<{ token: string; path: string; expiresAt: number }> {
    const secret = (await ensureDesktopGatewayKey()) ?? process.env.POLARIS_AUTH_SECRET ?? "";
    if (!secret) throw new Error("POLARIS_AUTH_SECRET is not set");
    const now = Date.now();
    return {
        token: signDesktopTicket(claims, secret, now),
        path: DESKTOP_GATEWAY_PATHS[claims.proto],
        expiresAt: now + DESKTOP_TICKET_MS
    };
}

// Remote support (host API 1.21): the one-shot ticket each end of a session
// is admitted to the relay with, and the keyed hash its code's rendezvous
// digits are stored under.
export async function mintSupportTicket(
    claims: Parameters<typeof supportTicket.mintSupportTicket>[0]
): Promise<ReturnType<typeof supportTicket.mintSupportTicket>> {
    return supportTicket.mintSupportTicket(claims);
}

export async function hashSupportRendezvous(rendezvous: string): Promise<string> {
    return supportTicket.hashSupportRendezvous(rendezvous);
}

/** Seal a computer's password for storing. */
export async function sealRemoteSecret(secret: string): Promise<SealedSecret> {
    const blob = encryptSecret(secret, loadEnv().POLARIS_MASTER_KEY);
    return { encryptedSecret: blob.ciphertext, secretNonce: blob.nonce, secretKeyId: blob.keyId };
}

/** The stored password, or null when there is none or the key it was sealed under is gone. */
export async function openRemoteSecret(sealed: {
    readonly encryptedSecret: Uint8Array | null;
    readonly secretNonce: Uint8Array | null;
    readonly secretKeyId: string | null;
}): Promise<string | null> {
    if (!sealed.encryptedSecret || !sealed.secretNonce) return null;
    try {
        return decryptSecret(
            {
                ciphertext: Buffer.from(sealed.encryptedSecret),
                nonce: Buffer.from(sealed.secretNonce),
                keyId: sealed.secretKeyId ?? ""
            },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch {
        return null;
    }
}
/** The tailnet connector's module, loaded only when a tailnet path needs it (it brings the host daemon's client). */
const tailnetModule = () => import("@/lib/remote-desktops-tailnet");

// ---------------------------------------------------------------------------
// Network paths (host API 1.15)
// ---------------------------------------------------------------------------

/** A network path as stored: its kind, non-secret settings and sealed sign-in. */
export interface StoredPath {
    /** Names a tailnet path's connector; an SSH path does not need it. */
    readonly id?: string;
    readonly kind: string;
    readonly config: unknown;
    readonly encryptedSecret: Uint8Array | null;
    readonly secretNonce: Uint8Array | null;
    readonly secretKeyId: string | null;
}

/**
 * What the gateway dials through: an SSH jump host with its sign-in, or a
 * tailnet path's connector (`socks`, its SOCKS5 proxy on a network only the
 * dashboard and the gateway's container share). Server-side only, never sent to a browser.
 */
export type PathVia = SshVia | SocksVia;

export interface SocksVia {
    readonly socks: { readonly host: string; readonly port: number };
}

export interface SshVia {
    readonly socks?: undefined;
    readonly host: string;
    readonly port: number;
    readonly username: string;
    readonly password?: string;
    readonly privateKey?: string;
    readonly passphrase?: string;
    readonly hostKeys: readonly string[];
}

const sshConfigSchema = z.object({
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    username: z.string().min(1).max(64),
    hostKeys: z.array(z.string().max(4096)).max(8).default([])
});

const pathSecretSchema = z.object({
    password: z.string().max(256).optional(),
    privateKey: z.string().max(16_384).optional(),
    passphrase: z.string().max(256).optional()
});

export type PathSecret = z.infer<typeof pathSecretSchema>;

/** Seal a path's sign-in (password, or key and passphrase) for storing. */
export async function sealPathSecret(secret: PathSecret): Promise<SealedSecret> {
    return sealRemoteSecret(JSON.stringify(pathSecretSchema.parse(secret)));
}

/**
 * A stored path as the gateway dials it, or null when it is not a kind that
 * can carry a session here, or its sign-in cannot be opened (the key it was
 * sealed under is gone).
 */
export async function pathVia(path: StoredPath): Promise<PathVia | null> {
    if (path.kind === "tailscale") {
        const tailnet = await tailnetModule();
        if (!path.id || tailnet.tailnetSupport() !== "ready") return null;
        return {
            socks: {
                host: tailnet.connectorNames(path.id).service,
                port: tailnet.CONNECTOR_SOCKS_PORT
            }
        };
    }
    if (path.kind !== "ssh") return null;
    const config = sshConfigSchema.safeParse(path.config);
    if (!config.success) return null;
    const opened = await openRemoteSecret(path);
    if (opened === null) return null;
    let secret: PathSecret;
    try {
        secret = pathSecretSchema.parse(JSON.parse(opened));
    } catch {
        return null;
    }
    if (!secret.password && !secret.privateKey) return null;
    return { ...config.data, ...secret };
}

/** What a check found: reachable, or why not (the app's model/reach.ts), and a jump host's key when asked. */
export interface ProbeAnswer {
    readonly reason: string;
    readonly hostKey?: string;
}

const probeAnswerSchema = z.object({
    reason: z.string().regex(/^[a-zA-Z]{1,32}$/),
    hostKey: z.string().max(4096).optional()
});

/** Where a Check is asked, in order: the gateway's own container when the
 *  dashboard holds its key, then the dashboard's in-process gateway, which the
 *  limited edition and an install without the container only have. */
export function desktopProbeTargets(
    env: NodeJS.ProcessEnv,
    gatewayKey: string | null
): { url: string; key: string }[] {
    const local = {
        url: `http://127.0.0.1:${Number(env.POLARIS_WS_PORT || 3001)}/desktop/probe`,
        key: env.POLARIS_AUTH_SECRET ?? ""
    };
    if (!gatewayKey) return [local];
    const service = (env.POLARIS_DESKTOP_GATEWAY_URL || "http://desktop-gateway:3002").replace(
        /\/+$/,
        ""
    );
    return [{ url: `${service}/desktop/probe`, key: gatewayKey }, local];
}

/** Ask the desktop gateway, which makes every session's dial, to make this one. Null when it cannot be asked. */
async function askGateway(body: {
    host: string;
    port: number;
    via: PathVia | null;
    capture?: boolean;
}): Promise<ProbeAnswer | null> {
    for (const target of desktopProbeTargets(process.env, await ensureDesktopGatewayKey())) {
        let timedOut = false;
        const response = await fetch(target.url, {
            method: "POST",
            headers: { "content-type": "application/json", "x-internal-key": target.key },
            body: JSON.stringify(body),
            // A jump host's login and the computer's dial, each with its own ten seconds.
            signal: AbortSignal.timeout(25_000)
        }).catch((error: unknown) => {
            timedOut = error instanceof Error && error.name === "TimeoutError";
            return null;
        });
        // A gateway that took the whole dial and did not answer is the answer:
        // asking the next one would only make the reader wait twice as long.
        if (timedOut) return null;
        if (!response?.ok) continue;
        const parsed = probeAnswerSchema.safeParse(await response.json().catch(() => null));
        return parsed.success ? parsed.data : null;
    }
    return null;
}

/**
 * Whether this Polaris reaches a computer, directly or through a path. The
 * dial is the gateway's, so the answer is what a session would meet. Null
 * when the gateway could not be asked; `networkOff` when the path cannot carry
 * a session here.
 */
export async function probeRemoteDesktop(
    target: { host: string; port: number },
    path: StoredPath | null
): Promise<ProbeAnswer | null> {
    if (!path) return askGateway({ host: target.host, port: target.port, via: null });
    const via = await pathVia(path);
    if (!via) return { reason: "networkOff" };
    // A connector that is not signed in would answer every dial with a failure
    // that reads as the computer's; its own state is the true answer.
    if (
        via.socks &&
        path.id &&
        (await (await tailnetModule()).connectorStatus(path.id, null)).state !== "connected"
    ) {
        return { reason: "connectorDown" };
    }
    return askGateway({ host: target.host, port: target.port, via });
}

/**
 * Try an SSH jump host's sign-in before it is saved, and read its key to pin.
 * The check opens a forward to the jump host's own SSH port, so a server that
 * signs in but does not allow forwarding is caught here (`jumpForward`).
 */
export async function testSshPath(via: Omit<SshVia, "hostKeys">): Promise<ProbeAnswer | null> {
    return askGateway({
        host: "localhost",
        port: via.port,
        via: { ...via, hostKeys: [] },
        capture: true
    });
}

/** The organizations this account is on the roster of, and whether it manages each one's settings. */
export async function networkOrgs(
    userId: string
): Promise<{ id: string; name: string; manages: boolean }[]> {
    const actor = await orgActorFor(userId);
    const [owned, memberships, managed] = await Promise.all([
        prisma.organization.findMany({
            where: { ownerId: userId },
            select: { id: true, name: true },
            take: 100
        }),
        prisma.organizationMember.findMany({
            where: { userId },
            select: { org: { select: { id: true, name: true } } },
            take: 100
        }),
        managedConnectionOrgs(actor)
    ]);
    const managedIds = new Set(managed.map((org) => org.id));
    const all = new Map<string, string>();
    for (const org of owned) all.set(org.id, org.name);
    for (const { org } of memberships) all.set(org.id, org.name);
    return [...all]
        .map(([id, name]) => ({ id, name, manages: managedIds.has(id) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Tailnet paths (host API 1.15): each one's connector, started through the
// host daemon in the full edition (`remote-desktops-tailnet.ts`).
// ---------------------------------------------------------------------------

const tailnetConfigSchema = z.object({
    loginServer: z.string().url().max(253).nullable().default(null)
});

/** A tailnet path's control server, from its stored settings. Null is Tailscale's own. */
function loginServerOf(config: unknown): string | null {
    const parsed = tailnetConfigSchema.safeParse(config);
    return parsed.success ? parsed.data.loginServer : null;
}

/** The auth key in an opened tailnet secret, or null. */
function tailnetKeyOf(opened: string | null): string | null {
    if (opened === null) return null;
    try {
        const secret = z
            .object({ authKey: z.string().max(256).optional() })
            .safeParse(JSON.parse(opened));
        return secret.success ? (secret.data.authKey ?? null) : null;
    } catch {
        return null;
    }
}

/** Whether this Polaris can run a tailnet path's connector, or why not. */
export async function tailnetSupport(): Promise<TailnetSupport> {
    const tailnet = await tailnetModule();
    return tailnet.tailnetSupport();
}

/**
 * Start (or restart with what was saved) a tailnet path's connector. Its auth
 * key, when one was saved, is opened here and handed to the container only.
 * False when this Polaris cannot run one. `pull` as `startConnector` takes it.
 */
export async function startTailnetPath(
    path: StoredPath & { readonly id: string; readonly name: string },
    pull: ComposePullPolicy = "always"
): Promise<boolean> {
    const tailnet = await tailnetModule();
    if (path.kind !== "tailscale" || tailnet.tailnetSupport() !== "ready") return false;
    let authKey: string | null = null;
    if (path.encryptedSecret && path.secretNonce) {
        authKey = tailnetKeyOf(await openRemoteSecret(path));
    }
    await tailnet.startConnector(
        path.id,
        {
            loginServer: loginServerOf(path.config),
            authKey,
            hostname: tailnet.connectorHostname(path.name)
        },
        pull
    );
    return true;
}

/** The most tailnet paths one boot brings back; far past any real install. */
const REJOIN_MOST = 200;

/**
 * Start again every tailnet connector that is up, so both desktop gateways can
 * reach it. An update recreates the dashboard's and the gateway's containers,
 * which leaves them off each connector's sealed network, and every connect
 * through that network then reads as a connector that is down. Starting a
 * connector has the host daemon attach the dashboard and the gateway's container
 * to its sealed network again. Its image is not pulled, so a connector that is
 * running is left running rather than recreated. One that is off or stopped is
 * left as it is. Never throws.
 */
export async function rejoinTailnetConnectors(): Promise<void> {
    try {
        const tailnet = await tailnetModule();
        if (tailnet.tailnetSupport() !== "ready") return;
        const paths = await prisma.remoteNetworkPath.findMany({
            where: { kind: "tailscale" },
            select: {
                id: true,
                name: true,
                kind: true,
                config: true,
                encryptedSecret: true,
                secretNonce: true,
                secretKeyId: true
            },
            orderBy: { id: "asc" },
            take: REJOIN_MOST
        });
        for (const path of paths) {
            try {
                const { state } = await tailnet.connectorStatus(path.id, null);
                if (state === "off" || state === "stopped") continue;
                await startTailnetPath(path, "missing");
            } catch (error) {
                console.error(
                    "polaris: could not bring a network connector back within the gateway's reach:",
                    error
                );
            }
        }
    } catch (error) {
        console.error(
            "polaris: could not bring the network connectors back within the gateway's reach:",
            error
        );
    }
}

/** Where a tailnet path's connector stands. The login link only when `manager`. */
export async function tailnetPathStatus(
    path: { readonly id: string; readonly config: unknown },
    manager: boolean
): Promise<ConnectorStatus> {
    const tailnet = await tailnetModule();
    const status = await tailnet.connectorStatus(path.id, loginServerOf(path.config));
    return manager ? status : { ...status, loginUrl: null };
}

/** Sign a tailnet path's connector out and take it down. */
export async function removeTailnetPath(pathId: string): Promise<void> {
    const tailnet = await tailnetModule();
    if (tailnet.tailnetSupport() !== "ready") return;
    await tailnet.removeConnector(pathId);
}

/** Seal a tailnet path's auth key for storing. */
export async function sealTailnetKey(authKey: string): Promise<SealedSecret> {
    return sealRemoteSecret(JSON.stringify({ authKey: z.string().min(1).max(256).parse(authKey) }));
}
