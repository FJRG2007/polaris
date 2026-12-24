/**
 * A UniFi Network controller: the application UniFi access points are managed
 * through, whether it runs bare (its own port, 8443) or inside a UniFi OS
 * console.
 *
 * The bare application signs in at `/api/login`; a console signs in at
 * `/api/auth/login` and serves the same API under `/proxy/network`, and wants
 * the `X-CSRF-Token` it handed out on every change. Answers come wrapped as
 * `{ meta: { rc, msg }, data: [...] }`, and `rc` is what says whether it worked.
 * A device's `state` is 0 offline, 1 connected, 2 pending adoption.
 *
 * Server-only; the parsing below is pure and asserted against recorded replies.
 */

import { loggable } from "./routeros";
import type { Transport, TransportAnswer } from "./transport";

export type UnifiRefusal = "auth" | "notFound" | "rejected" | "unexpected";

export class UnifiError extends Error {
    constructor(
        readonly code: UnifiRefusal,
        readonly detail: string
    ) {
        super(detail || code);
        this.name = "UnifiError";
    }
}

export interface UnifiTarget {
    readonly base: string;
    readonly username: string;
    readonly password: string;
    readonly site: string;
    /** Known from an earlier sign-in; unknown on the first. */
    readonly unifiOs: boolean | null;
}

export interface UnifiSession {
    readonly prefix: string;
    readonly cookie: string;
    readonly csrf: string | null;
    readonly unifiOs: boolean;
}

/** Where a signed-in session outlives one controller object, so a read does not sign in again. */
export interface UnifiSessionStore {
    load(): UnifiSession | null;
    save(session: UnifiSession | null): void;
}

/** `name=value` of every cookie a reply set, ready for a `cookie` header. */
export function cookieHeader(lines: readonly string[]): string {
    return lines
        .map((line) => line.split(";")[0]?.trim() ?? "")
        .filter((pair) => /^[^=\s]+=/.test(pair))
        .join("; ");
}

function cookieValue(header: string, name: string): string | null {
    for (const pair of header.split("; ")) {
        const at = pair.indexOf("=");
        if (pair.slice(0, at) === name) return pair.slice(at + 1);
    }
    return null;
}

interface Envelope {
    readonly meta?: { readonly rc?: unknown; readonly msg?: unknown };
    readonly data?: unknown;
}

function parseEnvelope(text: string): Envelope | null {
    try {
        const parsed: unknown = JSON.parse(text);
        return typeof parsed === "object" && parsed !== null ? (parsed as Envelope) : null;
    } catch {
        return null;
    }
}

/** The data of an enveloped answer, or the controller's reason it refused. */
export function unwrapEnvelope(answer: Pick<TransportAnswer, "status" | "text">): unknown[] {
    const body = parseEnvelope(answer.text);
    const message = typeof body?.meta?.msg === "string" ? body.meta.msg : "";
    if (answer.status === 401 || message === "api.err.LoginRequired")
        throw new UnifiError("auth", message);
    if (answer.status === 404) throw new UnifiError("notFound", message);
    if (answer.status >= 300 || body?.meta?.rc !== "ok")
        throw new UnifiError(answer.status >= 500 || !body ? "unexpected" : "rejected", message);
    return Array.isArray(body?.data) ? body.data : [];
}

/** A record's id: an ObjectId, or a UUID from the newest controllers. */
const RECORD_ID = /^(?:[0-9a-f]{24}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** The rows of a `/v2/api` answer, which are the body itself, or the reason it refused. */
export function unwrapRows(answer: Pick<TransportAnswer, "status" | "text">): unknown[] {
    let body: unknown = null;
    try {
        body = JSON.parse(answer.text);
    } catch {
        // Told apart by the status below.
    }
    const code = (body as { code?: unknown } | null)?.code;
    const message = typeof code === "string" ? code : "";
    if (answer.status === 401) throw new UnifiError("auth", message);
    if (answer.status === 404) throw new UnifiError("notFound", message);
    if (answer.status >= 300)
        throw new UnifiError(answer.status >= 500 ? "unexpected" : "rejected", message);
    return Array.isArray(body) ? body : [];
}

/** A device's MAC as the controller keeps it. */
function stationMac(mac: string): string {
    const lower = mac.toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(lower)) throw new Error("bad mac");
    return lower;
}

export class UnifiController {
    private session: Promise<UnifiSession> | null = null;
    private known: UnifiSession | null = null;
    private readonly kept = new WeakSet<UnifiSession>();

    constructor(
        private readonly target: UnifiTarget,
        private readonly transport: Transport,
        private readonly store?: UnifiSessionStore
    ) {}

    /** Whether this controller turned out to be a UniFi OS console. */
    get unifiOs(): boolean | null {
        return this.known?.unifiOs ?? this.target.unifiOs;
    }

    private signIn(): Promise<UnifiSession> {
        if (this.session) return this.session;
        const stored = this.store?.load() ?? null;
        if (stored) {
            this.kept.add(stored);
            this.known = stored;
            this.session = Promise.resolve(stored);
            return this.session;
        }
        const pending = this.logIn().then(
            (session) => {
                this.known = session;
                this.store?.save(session);
                return session;
            },
            (error: unknown) => {
                if (this.session === pending) this.session = null;
                throw error;
            }
        );
        this.session = pending;
        return pending;
    }

    private async logIn(): Promise<UnifiSession> {
        const body = JSON.stringify({
            username: this.target.username,
            password: this.target.password
        });
        const tryOs = this.target.unifiOs !== false;
        if (tryOs) {
            const answer = await this.transport({
                method: "POST",
                url: `${this.target.base}/api/auth/login`,
                headers: { "content-type": "application/json", accept: "application/json" },
                body
            });
            if (answer.status === 200)
                return {
                    prefix: "/proxy/network",
                    cookie: cookieHeader(answer.cookies),
                    csrf: answer.header("x-csrf-token") ?? answer.header("x-updated-csrf-token"),
                    unifiOs: true
                };
            if (answer.status === 401 || answer.status === 403) throw new UnifiError("auth", "");
            if (this.target.unifiOs === true)
                throw new UnifiError("unexpected", `${answer.status}`);
        }
        const answer = await this.transport({
            method: "POST",
            url: `${this.target.base}/api/login`,
            headers: { "content-type": "application/json", accept: "application/json" },
            body
        });
        unwrapEnvelope(answer);
        const cookie = cookieHeader(answer.cookies);
        return { prefix: "", cookie, csrf: cookieValue(cookie, "csrf_token"), unifiOs: false };
    }

    /** A kept session the controller has since dropped is signed in again once. */
    private async call(
        method: "GET" | "POST" | "PUT" | "DELETE",
        path: string,
        body?: unknown,
        unwrap = unwrapEnvelope
    ): Promise<unknown[]> {
        const session = await this.signIn();
        try {
            return await this.send(session, method, path, body, unwrap);
        } catch (error) {
            if (!(error instanceof UnifiError) || error.code !== "auth" || !this.kept.has(session))
                throw error;
            if (this.known === session) {
                this.session = null;
                this.known = null;
                this.store?.save(null);
            }
            return this.send(await this.signIn(), method, path, body, unwrap);
        }
    }

    private async send(
        session: UnifiSession,
        method: "GET" | "POST" | "PUT" | "DELETE",
        path: string,
        body: unknown,
        unwrap: typeof unwrapEnvelope
    ): Promise<unknown[]> {
        const answer = await this.transport({
            method,
            url: `${this.target.base}${session.prefix}${path}`,
            headers: {
                accept: "application/json",
                cookie: session.cookie,
                ...(session.csrf ? { "x-csrf-token": session.csrf } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" })
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        try {
            return unwrap(answer);
        } catch (error) {
            if (method !== "GET" && error instanceof UnifiError && error.code !== "auth")
                console.error(
                    `polaris: UniFi refused ${method} ${path} (${answer.status}):`,
                    error.detail || "no reason given",
                    loggable(body)
                );
            throw error;
        }
    }

    private site(path: string): string {
        return `/api/s/${encodeURIComponent(this.target.site)}${path}`;
    }

    sites(): Promise<unknown[]> {
        return this.call("GET", "/api/self/sites");
    }

    devices(): Promise<unknown[]> {
        return this.call("GET", this.site("/stat/device"));
    }

    wlans(): Promise<unknown[]> {
        return this.call("GET", this.site("/rest/wlanconf"));
    }

    networks(): Promise<unknown[]> {
        return this.call("GET", this.site("/rest/networkconf"));
    }

    /** The groups of access points a Wi-Fi network can be broadcast on. */
    apGroups(): Promise<unknown[]> {
        const site = encodeURIComponent(this.target.site);
        return this.call("GET", `/v2/api/site/${site}/apgroups`, undefined, unwrapRows);
    }

    userGroups(): Promise<unknown[]> {
        return this.call("GET", this.site("/rest/usergroup"));
    }

    create(collection: "wlanconf" | "networkconf", body: object): Promise<unknown[]> {
        return this.call("POST", this.site(`/rest/${collection}`), body);
    }

    /** A change to one record must be a PUT to its id, or the controller makes a new one. */
    update(collection: "wlanconf" | "networkconf", id: string, body: object): Promise<unknown[]> {
        if (!RECORD_ID.test(id)) throw new Error("bad id");
        return this.call("PUT", this.site(`/rest/${collection}/${id}`), body);
    }

    remove(collection: "wlanconf" | "networkconf", id: string): Promise<unknown[]> {
        if (!RECORD_ID.test(id)) throw new Error("bad id");
        return this.call("DELETE", this.site(`/rest/${collection}/${id}`));
    }

    /** Every settings section of the site, each with its `key` and `_id`. */
    settings(): Promise<unknown[]> {
        return this.call("GET", this.site("/get/setting"));
    }

    /** Writes one settings section back, whole. */
    saveSetting(
        key: "super_mgmt" | "super_identity",
        id: string,
        body: object
    ): Promise<unknown[]> {
        if (!RECORD_ID.test(id)) throw new Error("bad id");
        return this.call("POST", this.site(`/set/setting/${key}/${id}`), body);
    }

    /** A change the application's own setup page makes, at a path outside the site. */
    command(path: string, body: object): Promise<unknown[]> {
        if (!path.startsWith("/api/")) throw new Error("bad path");
        return this.call("POST", path, body);
    }

    /** Whether a device is joined to this controller's Wi-Fi now (it also lists cabled ones). */
    async isOnWifi(mac: string): Promise<boolean> {
        const found = await this.call("GET", this.site(`/stat/sta/${stationMac(mac)}`));
        return found.some((one) => (one as Loose | null)?.is_wired === false);
    }

    /** Drops one device from the Wi-Fi, keeps it from joining, or lets it join again. */
    station(cmd: "kick-sta" | "block-sta" | "unblock-sta", mac: string): Promise<unknown[]> {
        return this.call("POST", this.site("/cmd/stamgr"), { cmd, mac: stationMac(mac) });
    }

    /** Asks the controller to adopt a device it can see waiting. */
    adopt(mac: string): Promise<unknown[]> {
        if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) throw new Error("bad mac");
        return this.call("POST", this.site("/cmd/devmgr"), { cmd: "adopt", mac });
    }
}

/* ------------------------------------------------------------------ status */

export type ApState = "offline" | "connected" | "pending" | "other";

export interface UnifiDevice {
    readonly mac: string;
    readonly name: string;
    readonly model: string;
    readonly type: string;
    readonly ip: string | null;
    readonly version: string;
    readonly state: ApState;
    readonly adopted: boolean;
    readonly uptime: number | null;
    readonly clients: number | null;
}

export interface UnifiWlan {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly security: string;
    readonly wpaMode: string;
    readonly wpa3: boolean;
    readonly wpa3Transition: boolean;
    readonly networkId: string | null;
}

export interface UnifiNetwork {
    readonly id: string;
    readonly name: string;
    readonly purpose: string;
    readonly vlan: number | null;
}

export interface UnifiStatus {
    readonly unifiOs: boolean;
    readonly devices: readonly UnifiDevice[];
    readonly wlans: readonly UnifiWlan[];
    readonly networks: readonly UnifiNetwork[];
    /** Counted over everything the controller has, whatever the lists hold. */
    readonly totals: { readonly devices: number; readonly wlans: number };
}

type Loose = Record<string, unknown>;

function text(value: unknown): string {
    return typeof value === "string" ? value : "";
}

function integer(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const STATES: Record<number, ApState> = { 0: "offline", 1: "connected", 2: "pending" };

/** The most devices and Wi-Fi networks one controller read sends; the rest are counted. */
export const MAX_UNIFI_DEVICES = 50_000;
export const MAX_UNIFI_WLANS = 4096;
/** The most networks sent, besides the ones those Wi-Fi networks are on. */
export const MAX_UNIFI_NETWORKS = 8192;

export function readDevices(data: readonly unknown[]): UnifiDevice[] {
    return data
        .filter((one): one is Loose => typeof one === "object" && one !== null)
        .map((one) => ({
            mac: text(one.mac).toLowerCase(),
            name: text(one.name),
            model: text(one.model),
            type: text(one.type),
            ip: text(one.ip) || null,
            version: text(one.version),
            state: STATES[integer(one.state) ?? -1] ?? "other",
            adopted: one.adopted === true,
            uptime: integer(one.uptime),
            clients: integer(one.num_sta)
        }))
        .filter((one) => one.mac !== "");
}

export function readWlans(data: readonly unknown[]): UnifiWlan[] {
    return data
        .filter((one): one is Loose => typeof one === "object" && one !== null)
        .map((one) => ({
            id: text(one._id),
            name: text(one.name),
            enabled: one.enabled !== false,
            security: text(one.security),
            wpaMode: text(one.wpa_mode),
            wpa3: one.wpa3_support === true,
            wpa3Transition: one.wpa3_transition === true,
            networkId: text(one.networkconf_id) || null
        }))
        .filter((one) => one.id !== "");
}

export function readNetworks(data: readonly unknown[]): UnifiNetwork[] {
    return data
        .filter((one): one is Loose => typeof one === "object" && one !== null)
        .map((one) => ({
            id: text(one._id),
            name: text(one.name),
            purpose: text(one.purpose),
            vlan: one.vlan_enabled === true ? integer(Number(one.vlan)) : null
        }))
        .filter((one) => one.id !== "");
}

export async function fetchUnifiStatus(controller: UnifiController): Promise<UnifiStatus> {
    const devices = readDevices(await controller.devices());
    const [wlans, networks] = await Promise.all([
        controller.wlans().then(readWlans),
        controller.networks().then(readNetworks)
    ]);
    const shown = wlans.slice(0, MAX_UNIFI_WLANS);
    const named = new Set(shown.map((one) => one.networkId));
    return {
        unifiOs: controller.unifiOs === true,
        devices: devices.slice(0, MAX_UNIFI_DEVICES),
        wlans: shown,
        networks: networks.filter((one, at) => at < MAX_UNIFI_NETWORKS || named.has(one.id)),
        totals: { devices: devices.length, wlans: wlans.length }
    };
}
