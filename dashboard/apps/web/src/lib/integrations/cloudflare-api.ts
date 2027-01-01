/**
 * Minimal Cloudflare API v4 client for the automated named-tunnel flow. With an
 * account-scoped API token (Account - Cloudflare Tunnel: Edit, Zone - DNS: Edit,
 * Zone: Read) Polaris can create a remotely-managed tunnel, read its connector
 * token, push its ingress rules, and manage the proxied DNS record - so an
 * operator only picks a hostname and Polaris does the rest. Only the endpoints
 * that flow uses are implemented here; every response shape we depend on is
 * checked before use so a changed or error payload throws instead of corrupting
 * state.
 */

import { z } from "zod";
import { DnsHostError } from "@/lib/dns/providers/driver";
import { isHostedElsewhere } from "@/lib/dns/providers/zone-id";

const API_BASE = "https://api.cloudflare.com/client/v4";

interface CfEnvelope<T> {
    success: boolean;
    errors?: Array<{ code?: number; message?: string }>;
    result: T;
}

/** What Cloudflare said when it refused a request, or that it could not be
 *  reached - sentences about the request, safe to show whoever made it. */
export class CloudflareApiError extends Error {
    /** The HTTP status Cloudflare answered with, when it answered at all. */
    readonly status: number | null;

    constructor(message: string, status: number | null = null) {
        super(message);
        this.name = "CloudflareApiError";
        this.status = status;
    }
}

/**
 * A token that also reaches the domains at the other DNS hosts an administrator
 * connected. What follows the mark is Cloudflare's own token, or nothing when no
 * Cloudflare account is connected.
 */
const EVERY_HOST = "every-dns-host:";

export function withEveryHost(cloudflareToken: string | null): string {
    return `${EVERY_HOST}${cloudflareToken ?? ""}`;
}

/** Loaded when a domain at another host is asked for, and never otherwise. */
const otherHosts = () => import("@/lib/dns/providers/gateway");

/** Cloudflare's own token inside one of either kind, or null when there is none. */
function ownToken(token: string): string | null {
    return token.startsWith(EVERY_HOST) ? token.slice(EVERY_HOST.length) || null : token;
}

/** Call the Cloudflare API and return `result`, throwing the API's own error text.
 *  A domain at another host is answered by that host, in the same terms. */
async function cf<T>(given: string, method: string, path: string, body?: unknown): Promise<T> {
    if (given.startsWith(EVERY_HOST) && isHostedElsewhere(path.split(/[/?]/)[2] ?? "")) {
        try {
            return (await (await otherHosts()).hostRequest(method, path, body)) as T;
        } catch (caught) {
            if (caught instanceof DnsHostError)
                throw new CloudflareApiError(caught.message, caught.status);
            throw caught;
        }
    }
    const token = ownToken(given);
    if (!token)
        throw new CloudflareApiError("This needs a Cloudflare account, and none is connected", 400);
    let res: Response;
    try {
        res = await fetch(`${API_BASE}${path}`, {
            method,
            cache: "no-store",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
    } catch (caught) {
        throw new CloudflareApiError(
            caught instanceof Error
                ? `Cloudflare unreachable: ${caught.message}`
                : "Cloudflare unreachable"
        );
    }
    const payload = (await res.json().catch(() => null)) as CfEnvelope<T> | null;
    if (!payload || typeof payload !== "object" || !payload.success) {
        const detail = payload?.errors
            ?.map((error) => error.message)
            .filter(Boolean)
            .join("; ");
        throw new CloudflareApiError(
            detail || `Cloudflare API error (HTTP ${res.status})`,
            res.status
        );
    }
    return payload.result;
}

/** Verify an API token is valid and active. */
export async function verifyToken(token: string): Promise<void> {
    const result = await cf<{ status?: string }>(token, "GET", "/user/tokens/verify");
    if (result?.status && result.status !== "active") {
        throw new Error(`The token is ${result.status}, not active`);
    }
}

export interface CfAccount {
    id: string;
    name: string;
}

/** The accounts this token can act on (usually one). */
export async function listAccounts(token: string): Promise<CfAccount[]> {
    const result = await cf<Array<{ id?: unknown; name?: unknown }>>(
        token,
        "GET",
        "/accounts?per_page=50"
    );
    if (!Array.isArray(result)) throw new Error("Unexpected accounts response from Cloudflare");
    return result
        .filter((entry): entry is { id: string; name: string } => typeof entry?.id === "string")
        .map((entry) => ({
            id: entry.id,
            name: typeof entry.name === "string" ? entry.name : entry.id
        }));
}

export interface CfZone {
    id: string;
    name: string;
}

/** The zones (domains) this token can manage DNS for, at Cloudflare and at every other
 *  host it reaches. A domain listed at both is said once, as Cloudflare has it. */
export async function listZones(token: string): Promise<CfZone[]> {
    if (!token.startsWith(EVERY_HOST)) return listOwnZones(token);
    const own = ownToken(token);
    const [mine, others] = await Promise.all([
        own ? listOwnZones(own) : [],
        otherHosts().then((module) => module.hostedZones())
    ]);
    const names = new Set(mine.map((zone) => zone.name));
    return [...mine, ...others.filter((zone) => !names.has(zone.name)).map(plainZone)];
}

const plainZone = ({ id, name }: CfZone): CfZone => ({ id, name });

async function listOwnZones(token: string): Promise<CfZone[]> {
    const result = await cf<Array<{ id?: unknown; name?: unknown }>>(
        token,
        "GET",
        "/zones?per_page=50"
    );
    if (!Array.isArray(result)) throw new Error("Unexpected zones response from Cloudflare");
    return result
        .filter(
            (entry): entry is { id: string; name: string } =>
                typeof entry?.id === "string" && typeof entry?.name === "string"
        )
        .map((entry) => ({ id: entry.id, name: entry.name }));
}

/** Zone names are matched as they are typed, and this many are read per page at most. */
const ZONE_PAGE_MAX = 50;

/** A zone as the API answers it, or null for a row missing its identity. */
function zoneOf(entry: unknown): CfZone | null {
    if (!entry || typeof entry !== "object") return null;
    const row = entry as { id?: unknown; name?: unknown };
    return typeof row.id === "string" && typeof row.name === "string"
        ? { id: row.id, name: row.name }
        : null;
}

/**
 * One page of the zones this token reaches, by name, narrowed by Cloudflare to
 * names containing `query` - so an account with any number of zones is read a
 * page at a time and searched where they live. `page` counts from 1; `more` says
 * whether a page follows.
 */
export async function listZonesPage(
    token: string,
    options: { query: string; page: number; perPage: number }
): Promise<{ zones: CfZone[]; more: boolean }> {
    const perPage = Math.min(Math.max(1, Math.floor(options.perPage)), ZONE_PAGE_MAX);
    const page = Math.max(1, Math.floor(options.page));
    const params = new URLSearchParams({
        page: String(page),
        per_page: String(perPage),
        order: "name",
        direction: "asc"
    });
    const query = options.query.trim().toLowerCase();
    // The other hosts' domains come first and Cloudflare's pages follow them.
    if (token.startsWith(EVERY_HOST)) {
        const others = (await (await otherHosts()).hostedZones()).filter((zone) =>
            zone.name.includes(query)
        );
        const ahead = Math.ceil(others.length / perPage);
        const own = ownToken(token);
        if (page > ahead)
            return own
                ? listZonesPage(own, { ...options, page: page - ahead })
                : { zones: [], more: false };
        return {
            zones: others.slice((page - 1) * perPage, page * perPage).map(plainZone),
            more: page < ahead || own !== null
        };
    }
    if (query) params.set("name", `contains:${query}`);
    const result = await cf<unknown[]>(token, "GET", `/zones?${params.toString()}`);
    if (!Array.isArray(result)) throw new Error("Unexpected zones response from Cloudflare");
    const zones = result.map(zoneOf).filter((zone): zone is CfZone => zone !== null);
    return { zones, more: result.length === perPage };
}

/** One zone by its id, or null when this token does not reach it. */
export async function getZone(token: string, zoneId: string): Promise<CfZone | null> {
    try {
        return zoneOf(await cf<unknown>(token, "GET", `/zones/${zoneId}`));
    } catch (caught) {
        if (caught instanceof CloudflareApiError && caught.status !== null && caught.status < 500)
            return null;
        throw caught;
    }
}

/** The zone whose name is the longest suffix of a hostname (app.example.com -> example.com), or null. */
export function zoneForHostname(zones: readonly CfZone[], hostname: string): CfZone | null {
    return (
        zones
            .filter((zone) => hostname === zone.name || hostname.endsWith(`.${zone.name}`))
            .sort((a, b) => b.name.length - a.name.length)[0] ?? null
    );
}

/** Find the zone whose name is the longest suffix of a hostname (app.example.com -> example.com). */
export async function resolveZoneForHostname(token: string, hostname: string): Promise<CfZone> {
    if (token.startsWith(EVERY_HOST)) return resolveAnywhere(token, hostname);
    const match = zoneForHostname(await listZones(token), hostname);
    if (!match) {
        throw new CloudflareApiError(
            `${hostname} is not on a domain in this Cloudflare account. Add the domain to Cloudflare first.`
        );
    }
    return match;
}

/** The same across every connected host, at the one the domain's nameservers name. */
async function resolveAnywhere(token: string, hostname: string): Promise<CfZone> {
    const own = ownToken(token);
    const module = await otherHosts();
    const [mine, others] = await Promise.allSettled([
        own ? listOwnZones(own) : Promise.resolve([]),
        module.hostedZones()
    ]);
    const zones = [
        ...(mine.status === "fulfilled"
            ? mine.value.map((zone) => ({ ...zone, provider: "cloudflare" }))
            : []),
        ...(others.status === "fulfilled" ? others.value : [])
    ];
    const name = zoneForHostname(zones, hostname)?.name;
    if (!name) {
        // One of them not answering is not the domain being nowhere.
        if (mine.status === "rejected") throw mine.reason;
        if (others.status === "rejected") throw others.reason;
        throw new CloudflareApiError(
            `${hostname} is not on a domain in any connected DNS account. Connect the one that manages it first.`
        );
    }
    const found = await module.servingZone(zones.filter((zone) => zone.name === name));
    if ("servedBy" in found)
        throw new CloudflareApiError(
            `${name} is served by ${found.servedBy}, so a record written in the connected account would change nothing. Connect ${found.servedBy}, or point the domain's nameservers at the account that is.`
        );
    return plainZone(found.zone);
}

export interface CfTunnel {
    id: string;
    name: string;
}

/** Create a remotely-managed tunnel (its ingress config lives on Cloudflare's edge). */
export async function createTunnel(
    token: string,
    accountId: string,
    name: string
): Promise<CfTunnel> {
    const result = await cf<{ id?: unknown; name?: unknown }>(
        token,
        "POST",
        `/accounts/${accountId}/cfd_tunnel`,
        {
            name,
            config_src: "cloudflare"
        }
    );
    if (typeof result?.id !== "string") throw new Error("Cloudflare did not return a tunnel id");
    return { id: result.id, name: typeof result.name === "string" ? result.name : name };
}

/** Fetch a tunnel's connector token (the value cloudflared runs with). */
export async function getTunnelToken(
    token: string,
    accountId: string,
    tunnelId: string
): Promise<string> {
    const result = await cf<unknown>(
        token,
        "GET",
        `/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`
    );
    if (typeof result !== "string" || !result)
        throw new Error("Cloudflare did not return a connector token");
    return result;
}

const TunnelConnections = z.array(
    z.object({
        id: z.string(),
        run_at: z.string().nullish(),
        conns: z
            .array(z.object({ origin_ip: z.string().nullish(), colo_name: z.string().nullish() }))
            .nullish()
    })
);

/** One cloudflared process connected to a tunnel. */
export interface CfTunnelConnector {
    readonly id: string;
    /** The public address of the machine running it, as Cloudflare saw it. */
    readonly originIps: readonly string[];
    readonly runAt: string | null;
}

/**
 * The connectors currently serving a tunnel. A connector with no open connection
 * is dropped. Endpoint: `GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/connections`
 * (https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/subresources/connections/methods/get/).
 */
export async function listTunnelConnectors(
    token: string,
    accountId: string,
    tunnelId: string
): Promise<CfTunnelConnector[]> {
    const result = await cf<unknown>(
        token,
        "GET",
        `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/connections`
    );
    const parsed = TunnelConnections.safeParse(result);
    if (!parsed.success) throw new CloudflareApiError("Cloudflare returned an unexpected connector list");
    return parsed.data
        .filter((connector) => (connector.conns ?? []).length > 0)
        .map((connector) => ({
            id: connector.id,
            originIps: [
                ...new Set(
                    (connector.conns ?? [])
                        .map((conn) => conn.origin_ip ?? "")
                        .filter((ip) => ip.length > 0)
                )
            ],
            runAt: connector.run_at ?? null
        }));
}

/** Replace a tunnel's ingress so `hostname` routes to `originUrl`, everything else 404s. */
export async function putTunnelIngress(
    token: string,
    accountId: string,
    tunnelId: string,
    hostname: string,
    originUrl: string
): Promise<void> {
    await cf(token, "PUT", `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, {
        config: {
            ingress: [{ hostname, service: originUrl }, { service: "http_status:404" }]
        }
    });
}

/**
 * Point the tunnel's ingress at a placeholder instead of the app, so a disabled
 * hostname keeps the tunnel connected (Cloudflare needs an ingress) and the name
 * reserved without exposing the service. Proxies to the Polaris repo for now.
 */
export async function putTunnelPlaceholder(
    token: string,
    accountId: string,
    tunnelId: string,
    hostname: string
): Promise<void> {
    await cf(token, "PUT", `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, {
        config: {
            ingress: [
                {
                    hostname,
                    service: "https://github.com/FJRG2007/polaris",
                    originRequest: { httpHostHeader: "github.com" }
                },
                { service: "http_status:404" }
            ]
        }
    });
}

export interface CfDnsRecord {
    id: string;
    /** What the record points at today (an IP for an A record). */
    content: string;
    /** Seconds, or 1 for Cloudflare's automatic TTL. */
    ttl?: number;
    proxied?: boolean;
    /** The record's free-text comment; Polaris keeps its instance tag there
     *  (`dns/instance-tag.ts`). */
    comment?: string | null;
}

/**
 * Every record of one type/name that already exists. Callers that are about to write a
 * name the operator may already be using check this first: an upsert replaces what is
 * there, and the name can be their domain's apex. All of them are returned, not the
 * first - a name legitimately holds several A records (an apex on a CDN usually has
 * two to four), and judging the name by one of them would both miss records pointing
 * elsewhere and leave them behind after a write.
 */
export async function findDnsRecords(
    token: string,
    zoneId: string,
    type: string,
    name: string
): Promise<CfDnsRecord[]> {
    const existing = await cf<
        Array<{ id?: unknown; content?: unknown; ttl?: unknown; proxied?: unknown; comment?: unknown }>
    >(token, "GET", `/zones/${zoneId}/dns_records?type=${type}&name=${encodeURIComponent(name)}`);
    if (!Array.isArray(existing)) return [];
    return existing
        .filter(
            (
                entry
            ): entry is {
                id: string;
                content?: unknown;
                ttl?: unknown;
                proxied?: unknown;
                comment?: unknown;
            } =>
                typeof entry?.id === "string"
        )
        .map((entry) => ({
            id: entry.id,
            content: typeof entry.content === "string" ? entry.content : "",
            ttl: typeof entry.ttl === "number" ? entry.ttl : 1,
            proxied: entry.proxied === true,
            comment: typeof entry.comment === "string" ? entry.comment : null
        }));
}

/**
 * Point an existing record at a new address, changing nothing else about it: its
 * proxy flag, TTL and comment stay as the operator left them. A PATCH of the one
 * field rather than a PUT of the record, which would reset whatever it did not name.
 */
export async function repointRecord(
    token: string,
    zoneId: string,
    recordId: string,
    content: string,
    /** Written with it when given: the comment carrying this instance's tag. */
    comment?: string
): Promise<void> {
    await cf(
        token,
        "PATCH",
        `/zones/${zoneId}/dns_records/${recordId}`,
        comment === undefined ? { content } : { content, comment }
    );
}

/** Delete every record of a type/name except one, so a name that round-robined between
 *  several addresses ends up pointing only where the caller asked. */
export async function pruneDnsRecords(
    token: string,
    zoneId: string,
    keepId: string,
    records: CfDnsRecord[]
): Promise<void> {
    for (const record of records) {
        if (record.id !== keepId) await deleteDnsRecordIfPresent(token, zoneId, record.id);
    }
}

/** Create or replace a DNS record of one type/name, returning its record id. */
async function upsertRecord(
    token: string,
    zoneId: string,
    record: {
        type: string;
        name: string;
        content: string;
        proxied: boolean;
        ttl: number;
        comment?: string;
    }
): Promise<string> {
    // The first is the one rewritten; a name holding several is the caller's business
    // (see pruneDnsRecords), since only it knows whether the others should survive.
    const [current] = await findDnsRecords(token, zoneId, record.type, record.name);
    if (current) {
        await cf(token, "PUT", `/zones/${zoneId}/dns_records/${current.id}`, record);
        return current.id;
    }
    const created = await cf<{ id?: unknown }>(
        token,
        "POST",
        `/zones/${zoneId}/dns_records`,
        record
    );
    if (typeof created?.id !== "string")
        throw new Error("Cloudflare did not return a DNS record id");
    return created.id;
}

/** A record as the proxy toggle needs it: what it is, where it points, and
 *  whether Cloudflare's proxy sits in front of it. */
export interface CfProxiableRecord {
    id: string;
    type: string;
    name: string;
    content: string;
    proxied: boolean;
    ttl: number;
}

/** The address records (A, AAAA, CNAME) of one exact name. */
export async function findAddressRecords(
    token: string,
    zoneId: string,
    name: string
): Promise<CfProxiableRecord[]> {
    const rows = await cf<Array<Record<string, unknown>>>(
        token,
        "GET",
        `/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}&per_page=100`
    );
    if (!Array.isArray(rows)) return [];
    return rows
        .filter(
            (row) =>
                typeof row.id === "string" &&
                typeof row.type === "string" &&
                ["A", "AAAA", "CNAME"].includes(row.type) &&
                typeof row.content === "string"
        )
        .map((row) => ({
            id: row.id as string,
            type: row.type as string,
            name: typeof row.name === "string" ? row.name : name,
            content: row.content as string,
            proxied: row.proxied === true,
            ttl: typeof row.ttl === "number" ? row.ttl : 1
        }));
}

/** Put a record behind Cloudflare's proxy, or take it out. Only `proxied`
 *  changes; the record keeps pointing where it did. */
export async function setRecordProxied(
    token: string,
    zoneId: string,
    recordId: string,
    proxied: boolean
): Promise<void> {
    await cf(token, "PATCH", `/zones/${zoneId}/dns_records/${recordId}`, { proxied });
}

/** Create one address record, for a name a wildcard answered until now. */
export async function createAddressRecord(
    token: string,
    zoneId: string,
    record: { type: string; name: string; content: string; proxied: boolean }
): Promise<string> {
    const created = await cf<{ id?: unknown }>(token, "POST", `/zones/${zoneId}/dns_records`, {
        ...record,
        ttl: 1
    });
    if (typeof created?.id !== "string")
        throw new Error("Cloudflare did not return a DNS record id");
    return created.id;
}

/**
 * The zone's SSL/TLS mode - off, flexible, full or strict - or null when the
 * token cannot read zone settings. Behind the proxy, `flexible` reaches the
 * origin over plain HTTP, which Polaris' edge answers with a redirect to HTTPS:
 * a loop no visitor gets out of.
 */
export async function zoneSslMode(token: string, zoneId: string): Promise<string | null> {
    try {
        const result = await cf<{ value?: unknown }>(token, "GET", `/zones/${zoneId}/settings/ssl`);
        return typeof result?.value === "string" ? result.value : null;
    } catch {
        return null;
    }
}

/**
 * Empty Cloudflare's cache for whole hostnames, or for URL prefixes
 * (`host/path`). Cloudflare takes up to 100 per call on every plan, and on the
 * Free plan five calls a minute.
 */
export async function purgeCache(
    token: string,
    zoneId: string,
    what: { hosts: string[] } | { prefixes: string[] }
): Promise<void> {
    await cf(token, "POST", `/zones/${zoneId}/purge_cache`, what);
}

/** Point `hostname` at the tunnel via a proxied CNAME, creating or updating the record. */
export async function upsertTunnelCname(
    token: string,
    zoneId: string,
    hostname: string,
    tunnelId: string
): Promise<string> {
    return upsertRecord(token, zoneId, {
        type: "CNAME",
        name: hostname,
        content: `${tunnelId}.cfargotunnel.com`,
        proxied: true,
        ttl: 1
    });
}

/**
 * Point `hostname` (a zone host or its `*.` wildcard) straight at an IP. Left
 * unproxied: the record must resolve to the server's own address so Let's Encrypt
 * can validate it over HTTP and so the edge, not Cloudflare, terminates TLS.
 */
export async function upsertARecord(
    token: string,
    zoneId: string,
    hostname: string,
    ip: string,
    /** The comment to write, carrying this instance's tag (`dns/instance-tag.ts`). */
    comment?: string
): Promise<string> {
    return upsertRecord(token, zoneId, {
        type: "A",
        name: hostname,
        content: ip,
        proxied: false,
        ttl: 300,
        ...(comment ? { comment } : {})
    });
}

/**
 * Point a service record at a host and port, so a client that looks one up
 * connects without being told the port.
 *
 * The components go in `data` rather than in a packed `content` string: the API
 * documents each of them there, and a record written field by field is one the
 * next writer can read back the same way. Never proxied - Cloudflare's proxy
 * handles HTTP, and what looks a SRV record up is a game client.
 */
export async function upsertSrvRecord(
    token: string,
    zoneId: string,
    name: string,
    target: string,
    port: number
): Promise<string> {
    const record = {
        type: "SRV",
        name,
        ttl: 300,
        data: { priority: 0, weight: 5, port, target }
    };
    const [current] = await findDnsRecords(token, zoneId, "SRV", name);
    if (current) {
        await cf(token, "PUT", `/zones/${zoneId}/dns_records/${current.id}`, record);
        return current.id;
    }
    const created = await cf<{ id?: unknown }>(
        token,
        "POST",
        `/zones/${zoneId}/dns_records`,
        record
    );
    if (typeof created?.id !== "string")
        throw new Error("Cloudflare did not return a DNS record id");
    return created.id;
}

/**
 * Add one TXT record beside whatever is already at that name, returning its id so
 * the caller can take exactly that one away again.
 *
 * Never an update: a certificate for `example.com` and `*.example.com` is proven
 * by two different answers published at the same `_acme-challenge` name at the
 * same time, and rewriting the record in place leaves only the second - so the
 * first validation reads the wrong value and the whole order fails. A short TTL
 * because the record exists for the length of one validation.
 */
export async function createTxtRecord(
    token: string,
    zoneId: string,
    name: string,
    content: string
): Promise<string> {
    const created = await cf<{ id?: unknown }>(token, "POST", `/zones/${zoneId}/dns_records`, {
        type: "TXT",
        name,
        content,
        ttl: 60
    });
    if (typeof created?.id !== "string")
        throw new Error("Cloudflare did not return a DNS record id");
    return created.id;
}

/** One record as a mail server's DNS needs to read it: an MX has a priority,
 *  an SRV has its fields in `data`. */
export interface CfZoneRecord {
    readonly id: string;
    readonly type: string;
    readonly name: string;
    readonly content: string;
    readonly priority: number | null;
}

/**
 * A TXT record's value as one string. Cloudflare may hand the content back as
 * the quoted character-strings it is stored as (`"v=spf1 " "mx -all"`); read
 * that way, an SPF record would not be recognized as one, and a second would be
 * published beside it - which invalidates both.
 */
export function unquoteTxt(content: string): string {
    const trimmed = content.trim();
    if (!trimmed.startsWith('"')) return trimmed;
    const parts = [...trimmed.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) =>
        (match[1] ?? "").replace(/\\(.)/g, "$1")
    );
    return parts.length > 0 ? parts.join("") : trimmed;
}

/** Every record of one type at one name, with the fields a comparison needs. */
export async function listZoneRecords(
    token: string,
    zoneId: string,
    type: string,
    name: string
): Promise<CfZoneRecord[]> {
    const rows = await cf<Array<Record<string, unknown>>>(
        token,
        "GET",
        `/zones/${zoneId}/dns_records?type=${encodeURIComponent(type)}&name=${encodeURIComponent(name)}`
    );
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row) => {
        if (typeof row.id !== "string") return [];
        const data = (row.data ?? {}) as Record<string, unknown>;
        const raw = typeof row.content === "string" ? row.content : "";
        const content =
            type === "SRV"
                ? `${String(data.priority ?? 0)} ${String(data.weight ?? 0)} ${String(data.port ?? 0)} ${String(data.target ?? "")}`
                : type === "TXT"
                  ? unquoteTxt(raw)
                  : raw;
        return [
            {
                id: row.id,
                type,
                name: typeof row.name === "string" ? row.name : name,
                content,
                priority: typeof row.priority === "number" ? row.priority : null
            }
        ];
    });
}

/** The body Cloudflare takes for a mail record: MX carries a priority, SRV its
 *  fields in `data`, everything else a content string. Never proxied - a mail
 *  record is read by resolvers and mail servers, not browsers. */
function zoneRecordBody(record: {
    type: string;
    name: string;
    value: string;
    priority: number | null;
}): Record<string, unknown> {
    if (record.type === "SRV") {
        const [priority, weight, port, target] = record.value.split(" ");
        return {
            type: "SRV",
            name: record.name,
            ttl: 3600,
            data: { priority: Number(priority), weight: Number(weight), port: Number(port), target }
        };
    }
    return {
        type: record.type,
        name: record.name,
        content: record.value,
        ttl: 3600,
        proxied: false,
        ...(record.type === "MX" ? { priority: record.priority ?? 10 } : {})
    };
}

export async function createZoneRecord(
    token: string,
    zoneId: string,
    record: { type: string; name: string; value: string; priority: number | null }
): Promise<string> {
    const created = await cf<{ id?: unknown }>(
        token,
        "POST",
        `/zones/${zoneId}/dns_records`,
        zoneRecordBody(record)
    );
    if (typeof created?.id !== "string")
        throw new Error("Cloudflare did not return a DNS record id");
    return created.id;
}

/** One record as the zone holds it, for the record editor. */
export interface CfEditableRecord {
    id: string;
    type: string;
    name: string;
    /** The value as Cloudflare writes it out - for SRV and CAA, their fields in one line. */
    content: string;
    ttl: number;
    proxied: boolean;
    proxiable: boolean;
    priority: number | null;
    /** The separate fields of an SRV or CAA record. */
    data: Record<string, unknown> | null;
}

/** How many records are read per request, and the most pages read for one zone. */
const RECORDS_PER_PAGE = 100;
const MAX_RECORD_PAGES = 50;

/** One record from the API as the editor reads it, or null for a row missing its identity. */
function editableOf(entry: unknown): CfEditableRecord | null {
    if (!entry || typeof entry !== "object") return null;
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.type !== "string" || typeof row.name !== "string")
        return null;
    return {
        id: row.id,
        type: row.type,
        name: row.name,
        content: typeof row.content === "string" ? row.content : "",
        ttl: typeof row.ttl === "number" ? row.ttl : 1,
        proxied: row.proxied === true,
        proxiable: row.proxiable === true,
        priority: typeof row.priority === "number" ? row.priority : null,
        data:
            row.data && typeof row.data === "object" ? (row.data as Record<string, unknown>) : null
    };
}

/** Every record in a zone, page by page, in the order Cloudflare keeps them. */
export async function listDnsRecords(token: string, zoneId: string): Promise<CfEditableRecord[]> {
    const records: CfEditableRecord[] = [];
    for (let page = 1; page <= MAX_RECORD_PAGES; page += 1) {
        const batch = await cf<unknown[]>(
            token,
            "GET",
            `/zones/${zoneId}/dns_records?per_page=${RECORDS_PER_PAGE}&page=${page}`
        );
        if (!Array.isArray(batch))
            throw new Error("Unexpected DNS records response from Cloudflare");
        for (const entry of batch) {
            const record = editableOf(entry);
            if (record) records.push(record);
        }
        if (batch.length < RECORDS_PER_PAGE) break;
    }
    return records;
}

/**
 * Add a record, or replace the one with `recordId`, answering the record as the
 * zone now holds it - so the editor shows what Cloudflare stored rather than what
 * it asked for. `record` is the API's own shape.
 */
export async function saveDnsRecord(
    token: string,
    zoneId: string,
    recordId: string | null,
    record: object
): Promise<CfEditableRecord> {
    const saved = await cf<unknown>(
        token,
        recordId === null ? "POST" : "PUT",
        recordId === null
            ? `/zones/${zoneId}/dns_records`
            : `/zones/${zoneId}/dns_records/${recordId}`,
        record
    );
    const parsed = editableOf(saved);
    if (!parsed) throw new Error("Cloudflare did not return the saved DNS record");
    return parsed;
}

export async function updateZoneRecord(
    token: string,
    zoneId: string,
    recordId: string,
    record: { type: string; name: string; value: string; priority: number | null }
): Promise<void> {
    await cf(token, "PUT", `/zones/${zoneId}/dns_records/${recordId}`, zoneRecordBody(record));
}

/** Replace a record's every field with these. */

/** One record, or null when the zone has no record by that id. */
export async function getDnsRecord(
    token: string,
    zoneId: string,
    recordId: string
): Promise<{ id: string; type: string; name: string } | null> {
    try {
        const row = await cf<{ id?: unknown; type?: unknown; name?: unknown }>(
            token,
            "GET",
            `/zones/${zoneId}/dns_records/${recordId}`
        );
        return typeof row?.id === "string" &&
            typeof row.type === "string" &&
            typeof row.name === "string"
            ? { id: row.id, type: row.type, name: row.name }
            : null;
    } catch {
        return null;
    }
}

/** Best-effort deletion of a DNS record (teardown never blocks on it). */
export async function deleteDnsRecord(
    token: string,
    zoneId: string,
    recordId: string
): Promise<void> {
    await cf(token, "DELETE", `/zones/${zoneId}/dns_records/${recordId}`);
}

/**
 * Delete a record that may already be gone, and say which it was.
 *
 * A 404 is the outcome the caller wanted, so it is not an error here; anything
 * else (no answer, a refused token) throws, because then nobody knows whether the
 * record is still there and the caller has to try again later.
 */
export async function deleteDnsRecordIfPresent(
    token: string,
    zoneId: string,
    recordId: string
): Promise<"deleted" | "absent"> {
    try {
        await cf(token, "DELETE", `/zones/${zoneId}/dns_records/${recordId}`);
        return "deleted";
    } catch (caught) {
        if (caught instanceof CloudflareApiError && caught.status === 404) return "absent";
        throw caught;
    }
}

/** One record of a page of service records, with the fields a sweep compares. */
export interface CfSrvRecord {
    readonly id: string;
    readonly name: string;
    readonly target: string;
    readonly port: number;
}

/** The most records one page of a sweep reads. */
const SRV_PAGE_SIZE = 100;

/**
 * One page of the SRV records whose name starts and ends as given, so a sweep can
 * walk a zone of any size a bounded page at a time. `more` is whether another page
 * may follow; the filters narrow what Cloudflare sends, and a caller still checks
 * every name itself before it acts on one.
 */
export async function listSrvRecordsPage(
    token: string,
    zoneId: string,
    filter: { startsWith: string; endsWith: string },
    page: number
): Promise<{ records: CfSrvRecord[]; more: boolean }> {
    const query = new URLSearchParams({
        type: "SRV",
        "name.startswith": filter.startsWith,
        "name.endswith": filter.endsWith,
        per_page: String(SRV_PAGE_SIZE),
        page: String(page)
    });
    const rows = await cf<Array<Record<string, unknown>>>(
        token,
        "GET",
        `/zones/${zoneId}/dns_records?${query.toString()}`
    );
    if (!Array.isArray(rows)) return { records: [], more: false };
    const records = rows.flatMap((row) => {
        if (typeof row.id !== "string" || typeof row.name !== "string") return [];
        const data = (row.data ?? {}) as Record<string, unknown>;
        return [
            {
                id: row.id,
                name: row.name.toLowerCase(),
                target:
                    typeof data.target === "string"
                        ? data.target.toLowerCase().replace(/\.$/, "")
                        : "",
                port: typeof data.port === "number" ? data.port : 0
            }
        ];
    });
    return { records, more: rows.length >= SRV_PAGE_SIZE };
}

/** Best-effort deletion of a tunnel (only succeeds once its connector has stopped). */
export async function deleteTunnel(
    token: string,
    accountId: string,
    tunnelId: string
): Promise<void> {
    await cf(token, "DELETE", `/accounts/${accountId}/cfd_tunnel/${tunnelId}`);
}

/** A zone's DNSSEC state, and the DS record its registrar needs once it signs. */
export interface CfDnssec {
    /** active | pending | disabled | pending-disabled | error */
    readonly status: string;
    /** The whole DS record as a registrar's form takes it, once there is a key. */
    readonly ds: string | null;
}

function dnssecOf(result: unknown): CfDnssec {
    const body = result as { status?: unknown; ds?: unknown };
    if (typeof body?.status !== "string")
        throw new CloudflareApiError("Unexpected DNSSEC response from Cloudflare");
    return {
        status: body.status,
        ds: typeof body.ds === "string" && body.ds.trim() ? body.ds.trim() : null
    };
}

/** Where a zone's signing stands. Needs Zone - DNS: Read. */
export async function getZoneDnssec(token: string, zoneId: string): Promise<CfDnssec> {
    return dnssecOf(await cf<unknown>(token, "GET", `/zones/${encodeURIComponent(zoneId)}/dnssec`));
}

/** Sign a zone. Cloudflare answers `pending` until the DS record is at the
 *  registrar - which a domain registered with Cloudflare gets on its own. Needs
 *  Zone - DNS: Edit, the scope the token already has for records. */
export async function enableZoneDnssec(token: string, zoneId: string): Promise<CfDnssec> {
    return dnssecOf(
        await cf<unknown>(token, "PATCH", `/zones/${encodeURIComponent(zoneId)}/dnssec`, {
            status: "active"
        })
    );
}

/** Every address record (A, AAAA, CNAME) one name holds, whatever its type. */
export async function findNameRecords(
    token: string,
    zoneId: string,
    name: string
): Promise<CfEditableRecord[]> {
    const rows = await cf<unknown[]>(
        token,
        "GET",
        `/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}&per_page=${RECORDS_PER_PAGE}`
    );
    if (!Array.isArray(rows)) throw new Error("Unexpected DNS records response from Cloudflare");
    return rows
        .map(editableOf)
        .filter(
            (record): record is CfEditableRecord =>
                record !== null && ["A", "AAAA", "CNAME"].includes(record.type)
        );
}

/** Change one record's TTL and nothing else. */
export async function setRecordTtl(
    token: string,
    zoneId: string,
    recordId: string,
    ttl: number
): Promise<void> {
    await cf(token, "PATCH", `/zones/${zoneId}/dns_records/${recordId}`, { ttl });
}

/** Replace a tunnel's ingress so each hostname routes to `originUrl`, everything else 404s.
 *  TLS to the origin is not verified: the origin is this machine's own edge, reached
 *  by its container name, which no certificate names. */
export async function putTunnelHosts(
    token: string,
    accountId: string,
    tunnelId: string,
    hostnames: readonly string[],
    originUrl: string
): Promise<void> {
    await cf(token, "PUT", `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, {
        config: {
            ingress: [
                ...hostnames.map((hostname) => ({
                    hostname,
                    service: originUrl,
                    originRequest: { noTLSVerify: true }
                })),
                { service: "http_status:404" }
            ]
        }
    });
}
