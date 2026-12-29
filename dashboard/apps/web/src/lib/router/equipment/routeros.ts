/**
 * A RouterOS v7 router over its REST API, and what its replies say.
 *
 * The API is Basic auth on every request (the user's group needs the `rest-api`
 * and `api` policies), menus map to paths (`/ip/address` is `/rest/ip/address`),
 * GET lists, PUT adds, PATCH sets one record by its `.id`, DELETE removes and
 * POST runs any console command. Every value in a reply is a string, booleans
 * included (`"true"`), and an error is `{ error, message, detail }`. The router
 * ends any request at 60 seconds, so nothing long runs in the foreground.
 *
 * Server-only; the parsing below is pure and asserted against recorded replies.
 */

import type { Transport } from "./transport";
import { MAX_PORTS, totalsOf, type PortTotals } from "../ports";

/** A record as RouterOS sends it: every value a string. */
export type RosRecord = Readonly<Record<string, string>>;

export type RosRefusal = "auth" | "forbidden" | "notFound" | "rejected" | "unexpected";

/** The router answered, and said no. `detail` is the router's own reason. */
export class RouterOsError extends Error {
    constructor(
        readonly code: RosRefusal,
        readonly status: number,
        readonly detail: string
    ) {
        super(detail || code);
        this.name = "RouterOsError";
    }
}

/** Field names whose values never reach a log. */
const SECRET_FIELD = /pass|secret|key|token|script|contents/i;

/** Menus where a field the pattern above does not catch is a credential: a voucher's code is a Hotspot user's `name`. */
const SECRET_BY_MENU: Readonly<Record<string, readonly string[]>> = {
    "/ip/hotspot/user": ["name"]
};

/** A request body as a log line: field names and values, secrets and file contents hidden. */
export function loggable(body: unknown, path = ""): string {
    if (typeof body !== "object" || body === null) return "";
    const menu = path.replace(/\/\*[0-9A-F]+$/, "");
    const secret = SECRET_BY_MENU[menu] ?? [];
    return JSON.stringify(
        Object.fromEntries(
            Object.entries(body).map(([field, value]) => [
                field,
                SECRET_FIELD.test(field) || secret.includes(field)
                    ? "[hidden]"
                    : (typeof value === "object" ? JSON.stringify(value) : String(value)).slice(
                          0,
                          120
                      )
            ])
        )
    );
}

export interface RosTarget {
    readonly base: string;
    readonly username: string;
    readonly password: string;
}

function refusalOf(status: number): RosRefusal {
    if (status === 401) return "auth";
    if (status === 403) return "forbidden";
    if (status === 404) return "notFound";
    if (status === 400 || status === 406 || status === 409) return "rejected";
    return "unexpected";
}

/** The router's reason out of an error body, or empty. */
export function errorDetail(text: string): string {
    try {
        const body = JSON.parse(text) as { detail?: unknown; message?: unknown };
        const detail = typeof body.detail === "string" ? body.detail : "";
        const message = typeof body.message === "string" ? body.message : "";
        return (detail || message).slice(0, 300);
    } catch {
        return "";
    }
}

/** A menu path as the API takes it: `/ip/address`, never with `/rest`. */
const MENU = /^(\/[a-z0-9-]+)+$/;
/**
 * A record id: `*1A`, or the longer `**KCRj5c...` that RouterOS 7.23 gives the
 * records of `/file`. No `/`, `?` or `.`: the id goes into the request path.
 */
const RECORD_ID = /^(\*[0-9A-F]+|\*\*[A-Za-z0-9_+=-]{1,256})$/;

export class RouterOs {
    constructor(
        private readonly target: RosTarget,
        private readonly transport: Transport
    ) {}

    private async call(
        method: "GET" | "PUT" | "PATCH" | "DELETE" | "POST",
        path: string,
        body?: unknown
    ): Promise<unknown> {
        const auth = Buffer.from(`${this.target.username}:${this.target.password}`).toString(
            "base64"
        );
        const answer = await this.transport({
            method,
            url: `${this.target.base}/rest${path}`,
            headers: {
                authorization: `Basic ${auth}`,
                accept: "application/json",
                ...(body === undefined ? {} : { "content-type": "application/json" })
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        if (answer.status >= 300) {
            // A write the router refused: the screen says so in one sentence, so the
            // router's own reason is kept here, where it can be read.
            if (method !== "GET" && !(method === "DELETE" && answer.status === 404))
                console.error(
                    `polaris: RouterOS refused ${method} ${path} (${answer.status}):`,
                    errorDetail(answer.text) || "no reason given",
                    loggable(body, path)
                );
            throw new RouterOsError(
                refusalOf(answer.status),
                answer.status,
                errorDetail(answer.text)
            );
        }
        if (answer.text.trim() === "") return null;
        try {
            return JSON.parse(answer.text);
        } catch {
            throw new RouterOsError("unexpected", answer.status, "not JSON");
        }
    }

    /** Every record of a menu, or one menu's single record (`/system/resource`). */
    async list(
        menu: string,
        proplist?: readonly string[],
        /** Only the records whose fields equal these: `{ list: "name" }`. */
        where?: Readonly<Record<string, string>>
    ): Promise<RosRecord[]> {
        if (!MENU.test(menu)) throw new Error(`bad menu ${menu}`);
        const parts = [
            ...(proplist?.length ? [`.proplist=${proplist.join(",")}`] : []),
            ...Object.entries(where ?? {}).map(([field, value]) => {
                if (!/^[a-z][a-z0-9-]*$/.test(field)) throw new Error(`bad field ${field}`);
                return `${field}=${encodeURIComponent(value)}`;
            })
        ];
        const reply = await this.call("GET", `${menu}${parts.length ? `?${parts.join("&")}` : ""}`);
        return (Array.isArray(reply) ? reply : [reply]).filter(isRecord);
    }

    async one(menu: string): Promise<RosRecord> {
        return (await this.list(menu))[0] ?? {};
    }

    /** Adds a record and returns it as the router stored it. */
    async add(menu: string, fields: RosRecord): Promise<RosRecord> {
        if (!MENU.test(menu)) throw new Error(`bad menu ${menu}`);
        const reply = await this.call("PUT", menu, fields);
        return isRecord(reply) ? reply : {};
    }

    async set(menu: string, id: string, fields: RosRecord): Promise<void> {
        if (!MENU.test(menu) || !RECORD_ID.test(id)) throw new Error(`bad record ${menu} ${id}`);
        await this.call("PATCH", `${menu}/${id}`, fields);
    }

    /**
     * Removes a record; one that is already gone counts as removed, and answers
     * false. Records go on their own (a `/system/script/job` leaves the list once
     * its script ends, a scheduler may remove itself, a connection closes), and
     * the REST API answers DELETE of a missing id with 404:
     * https://manual.mikrotik.com/docs/developer-guides/rest-api/
     */
    async remove(menu: string, id: string): Promise<boolean> {
        if (!MENU.test(menu) || !RECORD_ID.test(id)) throw new Error(`bad record ${menu} ${id}`);
        try {
            await this.call("DELETE", `${menu}/${id}`);
            return true;
        } catch (error) {
            const gone =
                error instanceof RouterOsError &&
                (error.code === "notFound" || /no such item/i.test(error.detail));
            if (gone) return false;
            throw error;
        }
    }

    /** Runs a console command: `/execute`, `/system/script/run`. */
    async command(menu: string, fields: Readonly<Record<string, string>>): Promise<unknown> {
        if (!MENU.test(menu)) throw new Error(`bad menu ${menu}`);
        return this.call("POST", menu, fields);
    }
}

function isRecord(value: unknown): value is RosRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* ------------------------------------------------------------------ status */

export interface RosPort {
    readonly name: string;
    readonly type: string;
    readonly running: boolean;
    readonly disabled: boolean;
    /** An SFP-family cage rather than an RJ-45 port. */
    readonly sfp: boolean;
    /** The cage's kind as its name says it (`SFP`, `SFP+`, `SFP28`, `QSFP28`...), null for RJ-45. */
    readonly cage: string | null;
    readonly comment: string;
    readonly addresses: readonly string[];
}

export interface RosWan {
    readonly interface: string;
    /** `bound`, `searching...` - the DHCP client's own word - or `static`. */
    readonly status: string;
    readonly address: string | null;
    readonly gateway: string | null;
    /** The router routes the internet through this line right now. */
    readonly active: boolean;
    /** A static line whose route the router itself marks unusable: its gateway or probe stopped answering. */
    readonly unreachable?: boolean;
    /** Every check Polaris keeps through this line is failing: it has no internet. */
    readonly noInternet?: boolean;
}

export interface RosStatus {
    readonly board: string;
    readonly version: string;
    readonly uptime: string;
    readonly cpuLoad: number | null;
    readonly memoryUsed: number | null;
    readonly memoryTotal: number | null;
    readonly ports: readonly RosPort[];
    /** Counted over every port the router has, whatever `ports` holds. */
    readonly portTotals: PortTotals;
    /** The router has more ports than `MAX_PORTS`: `ports` is the first of them. */
    readonly portsTruncated: boolean;
    readonly wans: readonly RosWan[];
    /** The ports the router itself keeps for internet providers, in use or not:
     *  the members of its `WAN` interface list. */
    readonly wanPorts: readonly string[];
}

/** What a status read asks for, all in parallel. */
export interface RosStatusReplies {
    readonly resource: RosRecord;
    readonly interfaces: readonly RosRecord[];
    readonly addresses: readonly RosRecord[];
    readonly routes: readonly RosRecord[];
    readonly dhcpClients: readonly RosRecord[];
    readonly listMembers: readonly RosRecord[];
    /** The router's PPPoE sessions; a router that has none to show leaves it out. */
    readonly pppoeClients?: readonly RosRecord[];
    readonly watches?: readonly RosRecord[];
}

function number(value: string | undefined): number | null {
    if (value === undefined || value.trim() === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function yes(value: string | undefined): boolean {
    return value === "true" || value === "yes";
}

/**
 * The cage kind in a RouterOS port name: `sfp1` is SFP, `sfp-sfpplus1` SFP+,
 * `sfp28-1` SFP28, `qsfpplus1-1` QSFP+, `qsfp28-1-1` QSFP28.
 */
export function cageOf(name: string): string | null {
    const lower = name.toLowerCase();
    if (!/^q?sfp/.test(lower)) return null;
    const quad = lower.startsWith("q") ? "Q" : "";
    const speed = /^q?sfp(?:-q?sfp)?(plus|28|56|112|-?dd)/.exec(lower)?.[1];
    if (speed === "plus") return `${quad}SFP+`;
    if (speed) return `${quad}SFP${speed.replace("-", "").toUpperCase()}`;
    return `${quad}SFP`;
}

/** Interfaces that are ports of the box rather than something built on them. */
const PHYSICAL = new Set(["ether"]);

/** The address and port a route sends through: `192.168.1.1%ether1`, or the
 *  same from `immediate-gw` when the gateway is written without its port. */
export function lineOf(route: RosRecord): { address: string; port: string | null } {
    const split = (value: string) => {
        const cut = value.lastIndexOf("%");
        return cut < 0
            ? { address: value, port: null }
            : { address: value.slice(0, cut), port: value.slice(cut + 1) || null };
    };
    const written = split(route.gateway ?? "");
    if (written.port) return written;
    const immediate = split(route["immediate-gw"] ?? "");
    return { address: written.address, port: immediate.port };
}

export function readStatus(replies: RosStatusReplies): RosStatus {
    const { resource } = replies;
    const free = number(resource["free-memory"]);
    const total = number(resource["total-memory"]);
    // One pass over the addresses, not one per port: a stack has thousands of both.
    const addressesBy = new Map<string, string[]>();
    for (const one of replies.addresses) {
        if (!one.interface || !one.address || yes(one.disabled)) continue;
        const held = addressesBy.get(one.interface);
        if (held) held.push(one.address);
        else addressesBy.set(one.interface, [one.address]);
    }
    const addressesOf = (name: string) => addressesBy.get(name) ?? [];
    const every = replies.interfaces
        .filter((one) => PHYSICAL.has(one.type ?? ""))
        .map((one) => ({
            name: one.name ?? "",
            type: one.type ?? "",
            running: yes(one.running),
            disabled: yes(one.disabled),
            sfp: cageOf(one.name ?? "") !== null,
            cage: cageOf(one.name ?? ""),
            comment: one.comment ?? "",
            addresses: addressesOf(one.name ?? "")
        }))
        .filter((one) => one.name !== "");
    const ports = every.slice(0, MAX_PORTS);
    const defaults = replies.routes.filter((one) => one["dst-address"] === "0.0.0.0/0");
    // Two lines can share a gateway address (two modems on one subnet), so a
    // route names its line by interface: `192.168.1.1%ether1`. A route without
    // one is matched by its address alone.
    const carries = (route: RosRecord, gateway: string | null, port: string) => {
        const line = lineOf(route);
        return line.port ? line.port === port : line.address === gateway;
    };
    const wans: RosWan[] = replies.dhcpClients.map((client) => {
        const gateway = client.gateway || null;
        const port = client.interface ?? "";
        return {
            interface: port,
            status: client.status ?? "",
            address: client.address || null,
            gateway,
            active: defaults.some((route) => yes(route.active) && carries(route, gateway, port))
        };
    });
    for (const client of replies.pppoeClients ?? []) {
        const name = client.name ?? "";
        if (!client.interface || yes(client.disabled)) continue;
        const address = addressesOf(name)[0] ?? null;
        wans.push({
            interface: client.interface,
            status: yes(client.running) ? "bound" : "searching...",
            address,
            gateway: null,
            active: defaults.some(
                (route) =>
                    yes(route.active) &&
                    (route.gateway === name || (route["gateway-status"] ?? "").includes(name))
            )
        });
    }
    for (const route of defaults) {
        if (yes(route.dynamic)) continue;
        // Polaris's own routes point at a probe address: that is not a line.
        if ((route.comment ?? "").startsWith("polaris:wan:")) continue;
        const gateway = route.gateway ?? "";
        if (wans.some((one) => carries(route, one.gateway, one.interface))) continue;
        wans.push({
            interface: /^\d|:/.test(gateway) ? "" : gateway,
            status: "static",
            address: null,
            gateway: gateway || null,
            active: yes(route.active),
            unreachable:
                !yes(route.disabled) &&
                (yes(route.inactive) || /unreachable/i.test(route["gateway-status"] ?? ""))
        });
    }
    // A fixed line whose only default route is Polaris's is told by its probe route.
    for (const probe of replies.routes) {
        const id = /^polaris:wan:([a-z0-9]+):probe$/.exec(probe.comment ?? "")?.[1];
        const { address: gateway, port } = lineOf(probe);
        // A PPPoE session's probe names no port, and a DHCP line is listed already.
        if (!id || !port || wans.some((one) => one.interface === port)) continue;
        wans.push({
            interface: port,
            status: "static",
            address: null,
            gateway: gateway || null,
            active: defaults.some(
                (route) => route.comment === `polaris:wan:${id}:default` && yes(route.active)
            ),
            unreachable:
                !yes(probe.disabled) &&
                (yes(probe.inactive) || /unreachable/i.test(probe["gateway-status"] ?? ""))
        });
    }
    return {
        board: resource["board-name"] ?? "",
        version: resource.version ?? "",
        uptime: resource.uptime ?? "",
        cpuLoad: number(resource["cpu-load"]),
        memoryUsed: free !== null && total !== null ? total - free : null,
        memoryTotal: total,
        ports,
        portTotals: totalsOf(every.map((one) => ({ up: one.running, disabled: one.disabled }))),
        portsTruncated: every.length > ports.length,
        wans: withChecks(wans, replies.routes, replies.watches ?? []),
        wanPorts: wanPortsOf(replies.listMembers)
    };
}

/**
 * Marks the lines whose own checks all fail. A line's id is read from its probe
 * route (`polaris:wan:<id>:probe`, gateway `x%port`), its checks from the watches
 * of the same id.
 */
function withChecks(
    wans: readonly RosWan[],
    routes: readonly RosRecord[],
    watches: readonly RosRecord[]
): RosWan[] {
    const ids = new Map<string, string>();
    for (const route of routes) {
        const id = /^polaris:wan:([a-z0-9]+):probe2?$/.exec(route.comment ?? "")?.[1];
        const port = id ? lineOf(route).port : null;
        if (id && port) ids.set(port, id);
    }
    return wans.map((wan) => {
        const id = ids.get(wan.interface);
        if (!id) return wan;
        const own = new RegExp(`^polaris:wan:${id}:watch2?$`);
        const states = watches.filter((one) => own.test(one.comment ?? "")).map((one) => one.status);
        return states.length > 0 && states.every((state) => state === "down")
            ? { ...wan, noInternet: true }
            : wan;
    });
}

/**
 * The ports in the router's `WAN` interface list, which is where an operator says
 * which ports are for providers. A port waiting for its line has no address and
 * no route, so nothing else on the router tells it from a free one.
 */
export function wanPortsOf(members: readonly RosRecord[]): string[] {
    const names = members
        .filter((one) => one.list?.toUpperCase() === "WAN" && !yes(one.disabled))
        .map((one) => one.interface ?? "")
        .filter((name) => name !== "");
    return [...new Set(names)];
}

export async function fetchStatus(router: RouterOs): Promise<RosStatus> {
    const [resource, interfaces, addresses, routes, dhcpClients, listMembers, pppoeClients, watches] =
        await Promise.all([
            router.one("/system/resource"),
            router.list("/interface", ["name", "type", "running", "disabled", "comment"]),
            router.list("/ip/address", ["interface", "address", "disabled"]),
            router.list("/ip/route"),
            router.list("/ip/dhcp-client"),
            // Only marks ports: a router that will not answer this still has a status.
            router.list("/interface/list/member").catch(() => []),
            router.list("/interface/pppoe-client").catch(() => []),
            router.list("/tool/netwatch", ["comment", "status"]).catch(() => [])
        ]);
    return readStatus({
        resource,
        interfaces,
        addresses,
        routes,
        dhcpClients,
        listMembers,
        pppoeClients,
        watches
    });
}
