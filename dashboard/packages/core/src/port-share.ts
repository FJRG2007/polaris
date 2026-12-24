/**
 * Port sharing (`polaris share <port>`): the parts both ends must agree on.
 *
 * The dashboard and the CLI import this one module - the dashboard to validate a
 * request and render the public end, the CLI and the desktop app to validate
 * their flags and render the end on the sharing machine - so the rules for a
 * share's name, its expiry and the tunnel config it runs cannot drift between
 * them. Pure and dependency-free apart from zod: no node:crypto, no network.
 */

import { z } from "zod";

export const SHARE_PROTOCOLS = ["http", "tcp", "udp"] as const;
export type ShareProtocol = (typeof SHARE_PROTOCOLS)[number];

/** Who may open a share: anybody, anybody with the password, or members of one
 *  organization signed in to Polaris. */
export const SHARE_ACCESS = ["public", "password", "org"] as const;
export type ShareAccess = (typeof SHARE_ACCESS)[number];

/** Where the sharing end runs. */
export const SHARE_ORIGINS = ["cli", "desktop", "server"] as const;
export type ShareOrigin = (typeof SHARE_ORIGINS)[number];

/** Seconds between the sharing end's heartbeats, and how long a temporary share
 *  lives without one before Polaris takes it down. */
export const SHARE_HEARTBEAT_SECONDS = 30;
export const SHARE_STALE_SECONDS = 120;

/** The longest a share may be set to last: thirty days. */
export const SHARE_MAX_SECONDS = 30 * 24 * 3600;

/** The port each end of a share's tunnel uses inside the tunnel. Never on a host. */
export const SHARE_TUNNEL_PORT = 8080;

/** Seconds between keepalives from the sharing end: under every common NAT timeout. */
export const SHARE_KEEPALIVE_SECONDS = 25;

/**
 * Names a share can never take, on top of the hostnames already in use: the ones a
 * visitor would mistake for Polaris itself or for the operator's own services.
 */
export const RESERVED_SHARE_NAMES: ReadonlySet<string> = new Set([
    "admin",
    "api",
    "app",
    "auth",
    "cdn",
    "dashboard",
    "edge",
    "ftp",
    "imap",
    "login",
    "mail",
    "mx",
    "ns1",
    "ns2",
    "oauth",
    "polaris",
    "pop",
    "smtp",
    "sso",
    "status",
    "traefik",
    "vpn",
    "webmail",
    "www"
]);

/** A share's name: one DNS label, 3 to 40 characters, lowercase. */
export const shareNameSchema = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/, "Use 3 to 40 lowercase letters, digits or hyphens")
    .refine((name) => !name.includes("--"), "Use 3 to 40 lowercase letters, digits or hyphens")
    .refine((name) => !RESERVED_SHARE_NAMES.has(name), "That name is reserved");

export const sharePortSchema = z.coerce.number().int().min(1).max(65535);

/** `30m`, `2h`, `7d`: how long a share lasts. */
export const shareExpirySchema = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^\d{1,5}[mhd]$/, "Use a number and m, h or d, such as 30m, 2h or 7d")
    .transform(parseExpiry)
    .refine((seconds) => seconds >= 60 && seconds <= SHARE_MAX_SECONDS, {
        message: "Between 1 minute and 30 days"
    });

/** Seconds in `30m`/`2h`/`7d`; NaN for anything else. */
export function parseExpiry(text: string): number {
    const match = /^(\d{1,5})([mhd])$/.exec(text.trim().toLowerCase());
    if (!match) return Number.NaN;
    const unit = match[2] === "m" ? 60 : match[2] === "h" ? 3600 : 86400;
    return Number(match[1]) * unit;
}

/** What a sharing client sends to open a share. */
export const shareCreateSchema = z
    .object({
        port: sharePortSchema,
        protocol: z.enum(SHARE_PROTOCOLS).default("http"),
        name: shareNameSchema.optional(),
        access: z.enum(SHARE_ACCESS).default("public"),
        password: z.string().min(8, "At least 8 characters").max(200).optional(),
        /** Absent with access "org": the caller's only organization. */
        orgId: z.string().uuid().optional(),
        /** Seconds; absent for a share that ends with the process (or is kept). */
        expiresIn: z.number().int().min(60).max(SHARE_MAX_SECONDS).optional(),
        /** Kept after the process ends, until stopped or expired. */
        keep: z.boolean().default(false),
        /** The public server; absent for this Polaris's own machine. */
        serverId: z.string().uuid().optional(),
        origin: z.enum(["cli", "desktop"]).default("cli"),
        originLabel: z.string().trim().min(1).max(80).default("Unknown computer"),
        /** The sharing end's WireGuard public key: its private half never leaves it. */
        publicKey: z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/, "Not a WireGuard key"),
        /** Public HTTP with no password and no sign-in: refused unless set. */
        confirmPublic: z.boolean().default(false)
    })
    .superRefine((input, ctx) => {
        if (input.access === "password" && !input.password)
            ctx.addIssue({ code: "custom", path: ["password"], message: "A password share needs a password" });
        if (input.access !== "password" && input.password)
            ctx.addIssue({ code: "custom", path: ["access"], message: "A password needs access set to password" });
        if (input.access !== "public" && input.protocol !== "http")
            ctx.addIssue({
                code: "custom",
                path: ["access"],
                message: "A password or sign-in only protects HTTP shares"
            });
        if (input.protocol === "http" && input.access === "public" && !input.confirmPublic)
            ctx.addIssue({
                code: "custom",
                path: ["access"],
                message: "Anybody with the address could open it: confirm a public share"
            });
    });

export type ShareCreateInput = z.input<typeof shareCreateSchema>;

/** What Polaris answers when it opens a share. */
export const shareOpenedSchema = z.object({
    id: z.string().uuid(),
    name: z.string(),
    protocol: z.enum(SHARE_PROTOCOLS),
    /** `https://name.zone` for HTTP, `host:port` for TCP and UDP. */
    address: z.string(),
    /** host:port the sharing end's WireGuard dials. */
    endpoint: z.string(),
    /** The public end's WireGuard key. */
    serverPublicKey: z.string(),
    /** This end's tunnel address and the public end's. */
    localAddress: z.string(),
    serverAddress: z.string(),
    expiresAt: z.string().nullable(),
    temporary: z.boolean(),
    heartbeatSeconds: z.number().int().positive()
});

export type ShareOpened = z.infer<typeof shareOpenedSchema>;

/** What a heartbeat answers: whether the share still exists, and where to dial
 *  now, since the public end may have moved behind a relay. */
export const shareHeartbeatSchema = z.object({
    alive: z.boolean(),
    endpoint: z.string().nullable()
});

/** The two tunnel addresses of every share: each share's tunnel is its own pair of
 *  namespaces, so the same two addresses serve them all. */
export const SHARE_SERVER_ADDRESS = "10.214.0.1";
export const SHARE_LOCAL_ADDRESS = "10.214.0.2";

/** A host:port: a name, an IPv4 address or a bracketed IPv6 one, and a port. */
export function isShareHostPort(value: string): boolean {
    const match = /^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/.exec(value);
    if (!match) return false;
    const port = Number(match[2]);
    return port >= 1 && port <= 65535;
}

function wgKey(value: string): string {
    if (!/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/.test(value)) throw new Error("Not a WireGuard key");
    return value;
}

/**
 * The sharing end's tunnel config: it dials the public end, keeps the NAT mapping
 * open, and hands whatever arrives on the tunnel port to the shared port on this
 * machine (or on `targetHost`, for a server's container sharing a host port).
 */
export function renderShareLocalConfig(input: {
    readonly privateKey: string;
    readonly serverPublicKey: string;
    readonly endpoint: string;
    readonly protocol: ShareProtocol;
    readonly localPort: number;
    readonly targetHost?: string;
}): string {
    if (!isShareHostPort(input.endpoint)) throw new Error("The public server's address is not a host and port");
    const port = sharePortSchema.parse(input.localPort);
    const host = input.targetHost ?? "127.0.0.1";
    if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error("The shared host is not a plain name");
    const forward =
        input.protocol === "udp"
            ? ["[UDPServerTunnel]", `ListenPort = ${SHARE_TUNNEL_PORT}`, `Target = ${host}:${port}`]
            : ["[TCPServerTunnel]", `ListenPort = ${SHARE_TUNNEL_PORT}`, `Target = ${host}:${port}`];
    return [
        "[Interface]",
        `PrivateKey = ${wgKey(input.privateKey)}`,
        `Address = ${SHARE_LOCAL_ADDRESS}/32`,
        "",
        "[Peer]",
        `PublicKey = ${wgKey(input.serverPublicKey)}`,
        `Endpoint = ${input.endpoint}`,
        `AllowedIPs = ${SHARE_SERVER_ADDRESS}/32`,
        `PersistentKeepalive = ${SHARE_KEEPALIVE_SECONDS}`,
        "",
        ...forward,
        ""
    ].join("\n");
}

/**
 * The public end's tunnel config: listens for the sharing end on `listenPort` and
 * passes visitors on `bindPort` through the tunnel. For HTTP the edge is the only
 * visitor and `bindPort` is the tunnel port inside the container; for TCP and UDP it
 * is the public port, published on the server.
 */
export function renderSharePublicConfig(input: {
    readonly privateKey: string;
    readonly peerPublicKey: string;
    readonly listenPort: number;
    readonly protocol: ShareProtocol;
    readonly bindPort: number;
}): string {
    const listen = sharePortSchema.parse(input.listenPort);
    const bind = sharePortSchema.parse(input.bindPort);
    const forward =
        input.protocol === "udp"
            ? [
                  "[UDPProxyTunnel]",
                  `BindAddress = 0.0.0.0:${bind}`,
                  `Target = ${SHARE_LOCAL_ADDRESS}:${SHARE_TUNNEL_PORT}`
              ]
            : [
                  "[TCPClientTunnel]",
                  `BindAddress = 0.0.0.0:${bind}`,
                  `Target = ${SHARE_LOCAL_ADDRESS}:${SHARE_TUNNEL_PORT}`
              ];
    return [
        "[Interface]",
        `PrivateKey = ${wgKey(input.privateKey)}`,
        `Address = ${SHARE_SERVER_ADDRESS}/32`,
        `ListenPort = ${listen}`,
        "",
        "[Peer]",
        `PublicKey = ${wgKey(input.peerPublicKey)}`,
        `AllowedIPs = ${SHARE_LOCAL_ADDRESS}/32`,
        "",
        ...forward,
        ""
    ].join("\n");
}
