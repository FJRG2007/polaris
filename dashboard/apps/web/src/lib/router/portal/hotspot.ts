/**
 * What a captive-portal network is on a RouterOS router, as records and files.
 *
 * The router runs its own Hotspot on the network's VLAN interface. Its login page
 * is a tiny file that sends the guest to Polaris, on the address Polaris holds on
 * that network (the walled garden lets exactly that address through before login).
 * Polaris checks the code or the registration and sends the browser back to the
 * Hotspot's login URL with a user it made on the router; the router then does what
 * it always does - opens the internet, counts time and data, drops the session at
 * the limit. Polaris never sits in the data path.
 *
 * Everything here is pure, so each record and file is asserted in a test.
 */

import type { OwnedRecord } from "../equipment/reconcile";

/** The path the edge answers on the guest network, on plain HTTP. */
export const PORTAL_PATH = "/guest-portal";
/** Where an account signs in: on Polaris's public HTTPS address, never the guest's plain HTTP. */
export const SIGN_IN_PATH = "/api/router/portal/account";
/** The password screen of the same flow, on the same host. */
export const PASSWORD_PAGE = "/oauth/guest-network";
/** Prefix of every file Polaris writes, and so the only ones it removes. */
export const PORTAL_DIR_PREFIX = "polaris-portal-";
/** Comment on a Hotspot user Polaris made: `polaris-portal:v:<voucherId>` or `:g:<guestId>`. */
export const USER_COMMENT = "polaris-portal:";

export const HOTSPOT_MENUS = [
    "/ip/hotspot/profile",
    "/ip/hotspot",
    "/ip/hotspot/walled-garden/ip"
] as const;

export const HOTSPOT_WRITABLE: Readonly<Record<string, readonly string[]>> = {
    "/ip/hotspot/profile": [
        "name",
        "hotspot-address",
        "html-directory",
        "login-by",
        "use-radius"
    ],
    "/ip/hotspot": ["name", "interface", "profile", "address-pool", "idle-timeout", "disabled"],
    "/ip/hotspot/walled-garden/ip": [
        "action",
        "dst-address",
        "dst-host",
        "dst-port",
        "protocol",
        "server"
    ]
};

export interface PortalTarget {
    readonly id: string;
    readonly gateway: string;
    /** The address Polaris holds on the network: where the login page lives. */
    readonly leg: string;
}

/** `root` is where the router keeps files: "" on most, "flash/" on devices with a flash disk. */
export function portalNames(id: string, root = "") {
    return {
        profile: `polaris-${id}`,
        server: `polaris-${id}`,
        directory: `${root}${PORTAL_DIR_PREFIX}${id}`
    };
}

/** Lets a guest who is not in yet reach the sign-in page: that one host, HTTPS only. */
export function signInRecord(networkId: string, host: string): OwnedRecord {
    return {
        menu: "/ip/hotspot/walled-garden/ip",
        key: `hs:${networkId}:signin`,
        fields: {
            action: "accept",
            "dst-host": host,
            "dst-port": "443",
            protocol: "tcp",
            server: portalNames(networkId).server
        }
    };
}

/** The Hotspot, its profile and the walled garden for one network. */
export function portalRecords(
    network: PortalTarget,
    vlanInterface: string,
    root = "",
    signInHost: string | null = null
): OwnedRecord[] {
    const names = portalNames(network.id, root);
    const key = `hs:${network.id}`;
    return [
        {
            menu: "/ip/hotspot/profile",
            key,
            fields: {
                name: names.profile,
                "hotspot-address": network.gateway,
                "html-directory": names.directory,
                "login-by": "http-pap",
                "use-radius": "no"
            }
        },
        {
            menu: "/ip/hotspot",
            key,
            fields: {
                name: names.server,
                interface: vlanInterface,
                profile: names.profile,
                // The network's own DHCP server hands out addresses.
                "address-pool": "none",
                "idle-timeout": "none",
                disabled: "no"
            }
        },
        {
            menu: "/ip/hotspot/walled-garden/ip",
            key,
            fields: {
                action: "accept",
                "dst-address": network.leg,
                "dst-port": "80",
                protocol: "tcp",
                server: names.server
            }
        },
        ...(signInHost ? [signInRecord(network.id, signInHost)] : [])
    ];
}

/* ------------------------------------------------------------------ files */

export interface PortalFile {
    readonly name: string;
    readonly contents: string;
}

/** The sign-in page's look, cut to what fits a file the router serves. */
const STYLE =
    "body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;background:#0f1115;color:#e8eaee}" +
    "main{text-align:center;padding:1.5rem}a{display:inline-block;padding:.7rem 1.6rem;border-radius:8px;background:#6c8cff;color:#0b0d12;font-weight:600;text-decoration:none}";

/** Titled, so the phone's sign-in window says whose network it is for the moment
 *  it shows this page instead of naming it after the router. */
const page = (head: string, body: string) =>
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Polaris</title><style>${STYLE}</style>${head}</head><body><main>${body}</main></body></html>`;

/** The login URL on the Polaris side, with the Hotspot's own variables in it. */
export function portalLoginUrl(router: string, network: PortalTarget): string {
    const query = [
        `r=${router}`,
        `n=${network.id}`,
        "mac=$(mac)",
        "dst=$(link-orig-esc)",
        "$(if error)e=1$(endif)"
    ].join("&amp;");
    return `http://${network.leg}${PORTAL_PATH}?${query}`;
}

/**
 * The pages the Hotspot serves from the network's directory. Every page it may
 * ask for exists, so none falls back to a built-in one that has no way in.
 */
export function portalFiles(router: string, network: PortalTarget, root = ""): PortalFile[] {
    const directory = portalNames(network.id, root).directory;
    const login = portalLoginUrl(router, network);
    const toLogin = page(
        `<meta http-equiv="refresh" content="0; url=${login}">`,
        `<p><a href="${login}">Continue</a></p>`
    );
    const files: Record<string, string> = {
        "login.html": toLogin,
        "rlogin.html": toLogin,
        "redirect.html": toLogin,
        "logout.html": toLogin,
        "alogin.html": page(
            '<meta http-equiv="refresh" content="1; url=$(link-redirect)">',
            '<p><a href="$(link-redirect)">Continue</a></p>'
        ),
        "status.html": page(
            "",
            '<p>Online $(uptime)</p><p><a href="$(link-logout)">Log out</a></p>'
        ),
        "error.html": page("", "<p>$(error)</p>")
    };
    return Object.entries(files).map(([name, contents]) => ({
        name: `${directory}/${name}`,
        contents
    }));
}

/* ------------------------------------------------------------------ users */

/** A duration as RouterOS reads one: `1d2h30m`. */
export function rosDuration(minutes: number): string {
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    const rest = minutes % 60;
    return `${days ? `${days}d` : ""}${hours ? `${hours}h` : ""}${rest || (!days && !hours) ? `${rest}m` : ""}`;
}

export interface UserSpec {
    readonly name: string;
    readonly password: string;
    readonly server: string;
    readonly limitMinutes: number | null;
    readonly limitMegabytes: number | null;
    readonly comment: string;
    /** A user profile to take settings from; none is the router's default. */
    readonly profile?: string;
}

/**
 * The user profile that lets one user name be online on several devices:
 * RouterOS sets that number (`shared-users`) on a profile, not on a user. One
 * profile per number, made when the first code that needs it is entered. One
 * device needs none: that is the router's default.
 */
export const sharedProfileName = (devices: number) => `polaris-d${devices}`;

/** The Hotspot user that lets one voucher or one registered guest in. */
export function hotspotUser(spec: UserSpec): Record<string, string> {
    return {
        name: spec.name,
        password: spec.password,
        server: spec.server,
        ...(spec.profile ? { profile: spec.profile } : {}),
        ...(spec.limitMinutes ? { "limit-uptime": rosDuration(spec.limitMinutes) } : {}),
        ...(spec.limitMegabytes
            ? { "limit-bytes-total": String(spec.limitMegabytes * 1024 * 1024) }
            : {}),
        comment: spec.comment
    };
}

/** Where the browser goes to be let in: the Hotspot's login URL with the user's credentials. */
export function loginRedirect(
    gateway: string,
    user: { readonly name: string; readonly password: string },
    destination: string
): string {
    const query = new URLSearchParams({ username: user.name, password: user.password });
    if (destination) query.set("dst", destination);
    return `http://${gateway}/login?${query.toString()}`;
}

/* --------------------------------------------------------------- sessions */

export interface PortalSession {
    /** The router's id of the active session, what revoking it names. */
    readonly id: string;
    readonly user: string;
    readonly address: string;
    readonly mac: string;
    readonly uptime: string;
    readonly bytesIn: number;
    readonly bytesOut: number;
    /** `v:<voucher id>` or `g:<guest id>` when Polaris made the user, else "". */
    readonly owner: string;
}

function whole(value: string | undefined): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

/** The sessions on one Hotspot, joined to the users that own them. */
export function readSessions(
    active: readonly Readonly<Record<string, string>>[],
    users: readonly Readonly<Record<string, string>>[],
    server: string
): PortalSession[] {
    const owners = new Map(
        users.map((user) => {
            const comment = user.comment ?? "";
            return [
                user.name ?? "",
                comment.startsWith(USER_COMMENT) ? comment.slice(USER_COMMENT.length) : ""
            ] as const;
        })
    );
    return active
        .filter((one) => one.server === server && one[".id"])
        .map((one) => ({
            id: one[".id"]!,
            user: one.user ?? "",
            address: one.address ?? "",
            mac: one["mac-address"] ?? "",
            uptime: one.uptime ?? "",
            bytesIn: whole(one["bytes-in"]),
            bytesOut: whole(one["bytes-out"]),
            owner: owners.get(one.user ?? "") ?? ""
        }));
}
