/**
 * A RouterOS router's DNS: its upstream servers and cache, the static entries it
 * answers itself, DNS over HTTPS, and the rules that send every device's DNS
 * through it. Pure: what the router replied becomes typed values, and what a
 * person typed becomes the fields the router is told. No request is made here.
 *
 * Every value in a RouterOS reply is a string (`"true"`, `"2048KiB"`, `"1d"`).
 */

import { z } from "zod";
import type { RosRecord } from "./routeros";
import { listEntryKey } from "@/lib/list-entry";
import { durationSeconds } from "./firewall-time";
import { DNS_UPSTREAM_PRESETS } from "@/lib/dns-blocker/settings";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** A full or `::`-shortened IPv6 address, without a zone or a prefix. */
export function isIpv6(value: string): boolean {
    if (!/^[0-9a-f:]{2,39}$/i.test(value) || !value.includes(":")) return false;
    const halves = value.split("::");
    if (halves.length > 2) return false;
    const groups = halves.flatMap((half) => (half === "" ? [] : half.split(":")));
    if (!groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return false;
    return halves.length === 2 ? groups.length < 8 : groups.length === 8;
}

export const isIpv4 = (value: string) => IPV4.test(value);

const ipAddress = z
    .string()
    .trim()
    .toLowerCase()
    .refine((value) => isIpv4(value) || isIpv6(value), "badAddress");

const HOST_LABEL = "[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?";
const HOSTNAME = new RegExp(`^(${HOST_LABEL}\\.)*${HOST_LABEL}$`);

/** A DNS name as typed: trimmed, lowercase, no trailing dot, labels of up to 63 characters. */
export const hostname = z
    .string()
    .trim()
    .toLowerCase()
    .transform((value) => value.replace(/\.$/, ""))
    .refine((value) => value.length >= 1 && value.length <= 253 && HOSTNAME.test(value), "badName");

/** The longest a record or the cache keeps an answer: RouterOS stops at one week. */
export const MAX_TTL = 604_800;
export const DEFAULT_TTL = 86_400;
export const CACHE_KIB = { min: 512, max: 1_048_576, default: 2048 } as const;
export const MAX_SERVERS = 8;
export const MAX_STATIC = 500;
/** Cache rows one page of the viewer carries. */
export const CACHE_PAGE = 100;

const ttl = z.number().int("badTtl").min(1, "badTtl").max(MAX_TTL, "badTtl");

/* ----------------------------------------------------------------- settings */

export const DOH_PRESETS = {
    cloudflare: "https://cloudflare-dns.com/dns-query",
    google: "https://dns.google/dns-query",
    quad9: "https://dns.quad9.net/dns-query"
} as const;
export type DohPreset = keyof typeof DOH_PRESETS;

/** An HTTPS URL to a resolver's host: no credentials, no query, no fragment. */
export const dohUrl = z
    .string()
    .trim()
    .max(200, "badUrl")
    .refine((value) => {
        try {
            const url = new URL(value);
            return (
                url.protocol === "https:" &&
                url.username === "" &&
                url.password === "" &&
                url.search === "" &&
                url.hash === "" &&
                (HOSTNAME.test(url.hostname) || isIpv4(url.hostname))
            );
        } catch {
            return false;
        }
    }, "badUrl");

export const dohSchema = z.discriminatedUnion("provider", [
    z.object({ provider: z.literal("off") }),
    z.object({ provider: z.enum(["cloudflare", "google", "quad9"]) }),
    z.object({ provider: z.literal("custom"), url: dohUrl })
]);
export type DohChoice = z.infer<typeof dohSchema>;

export const dnsSettingsSchema = z.object({
    routerId: z.string().uuid(),
    servers: z.array(ipAddress).max(MAX_SERVERS, "tooMany"),
    allowRemote: z.boolean(),
    cacheKiB: z
        .number()
        .int("badCache")
        .min(CACHE_KIB.min, "badCache")
        .max(CACHE_KIB.max, "badCache"),
    cacheMaxTtl: ttl,
    doh: dohSchema
});
export type DnsSettingsInput = z.infer<typeof dnsSettingsSchema>;

export interface DnsSettings {
    readonly servers: string[];
    /** Servers the router learned from its internet line: shown, never written. */
    readonly dynamicServers: string[];
    readonly allowRemote: boolean;
    readonly cacheKiB: number;
    readonly cacheUsedKiB: number | null;
    readonly cacheMaxTtl: number;
    readonly doh: DohChoice;
    readonly verifyDoh: boolean;
}

const bool = (value: string | undefined) => value === "true" || value === "yes";

function list(value: string | undefined): string[] {
    return (value ?? "")
        .split(",")
        .map((one) => one.trim())
        .filter(Boolean);
}

function kib(value: string | undefined): number | null {
    const match = /^(\d+)\s*(KiB|MiB|GiB)?$/.exec((value ?? "").trim());
    if (!match) return null;
    const scale = match[2] === "GiB" ? 1_048_576 : match[2] === "MiB" ? 1024 : 1;
    return Number(match[1]) * scale;
}

export function dohChoiceOf(url: string | undefined): DohChoice {
    const value = (url ?? "").trim();
    if (value === "") return { provider: "off" };
    for (const [provider, preset] of Object.entries(DOH_PRESETS))
        if (preset === value) return { provider: provider as DohPreset };
    return { provider: "custom", url: value };
}

export function readDnsSettings(record: RosRecord): DnsSettings {
    return {
        servers: list(record.servers),
        dynamicServers: list(record["dynamic-servers"]),
        allowRemote: bool(record["allow-remote-requests"]),
        cacheKiB: kib(record["cache-size"]) ?? CACHE_KIB.default,
        cacheUsedKiB: kib(record["cache-used"]),
        cacheMaxTtl: durationSeconds(record["cache-max-ttl"]) ?? MAX_TTL,
        doh: dohChoiceOf(record["use-doh-server"]),
        verifyDoh: record["verify-doh-cert"] === undefined ? true : bool(record["verify-doh-cert"])
    };
}

/** The `/ip/dns/set` fields. The certificate check is on whenever DoH is: it is not a choice. */
export function dnsSettingsFields(input: DnsSettingsInput): Record<string, string> {
    const doh = input.doh;
    return {
        servers: input.servers.join(","),
        "allow-remote-requests": input.allowRemote ? "yes" : "no",
        "cache-size": `${input.cacheKiB}KiB`,
        "cache-max-ttl": `${input.cacheMaxTtl}s`,
        "use-doh-server":
            doh.provider === "off"
                ? ""
                : doh.provider === "custom"
                  ? doh.url
                  : DOH_PRESETS[doh.provider],
        "verify-doh-cert": "yes"
    };
}

/** Whether a `/certificate` listing holds an authority the router trusts. */
export function hasTrustedAuthorities(certificates: readonly RosRecord[]): boolean {
    return certificates.some((one) => bool(one.trusted) && !bool(one["private-key"]));
}

/* ----------------------------------------------------------- static entries */

export const STATIC_TYPES = ["A", "AAAA", "CNAME"] as const;
export type StaticType = (typeof STATIC_TYPES)[number];

const entryBase = {
    routerId: z.string().uuid(),
    ttl: ttl.default(DEFAULT_TTL),
    comment: z
        .string()
        .trim()
        .max(64, "tooLong")
        .regex(/^[^\p{Cc}]*$/u, "badText")
        .default("")
};

export const staticEntrySchema = z.discriminatedUnion("type", [
    z.object({
        ...entryBase,
        type: z.literal("A"),
        name: hostname,
        address: z.string().trim().refine(isIpv4, "badAddress")
    }),
    z.object({
        ...entryBase,
        type: z.literal("AAAA"),
        name: hostname,
        address: z.string().trim().toLowerCase().refine(isIpv6, "badAddress")
    }),
    z.object({ ...entryBase, type: z.literal("CNAME"), name: hostname, cname: hostname })
]);
export type StaticEntryInput = z.infer<typeof staticEntrySchema>;

export interface StaticEntry {
    readonly id: string;
    readonly name: string;
    /** A, AAAA, CNAME, or the router's own word for anything else (MX, TXT, FWD, regexp). */
    readonly type: string;
    /** The address, or the target of a CNAME; empty for kinds this screen does not edit. */
    readonly value: string;
    readonly ttl: number | null;
    readonly disabled: boolean;
    readonly comment: string;
    /** A record the screen can change: one of the three kinds, written by a person. */
    readonly editable: boolean;
}

export function readStaticEntry(record: RosRecord): StaticEntry | null {
    const id = record[".id"];
    if (!id) return null;
    const regexp = (record.regexp ?? "") !== "";
    const type = regexp
        ? "regexp"
        : (record.type ??
          (record.cname ? "CNAME" : (record.address ?? "").includes(":") ? "AAAA" : "A"));
    const plain = (STATIC_TYPES as readonly string[]).includes(type);
    return {
        id,
        name: record.name ?? record.regexp ?? "",
        type,
        value: type === "CNAME" ? (record.cname ?? "") : (record.address ?? ""),
        ttl: durationSeconds(record.ttl),
        disabled: bool(record.disabled),
        comment: record.comment ?? "",
        editable: plain && !bool(record.dynamic)
    };
}

export function readStaticEntries(records: readonly RosRecord[]): StaticEntry[] {
    return records
        .flatMap((one) => readStaticEntry(one) ?? [])
        .sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type));
}

/**
 * When two static entries are the same record: one kind, one name and one answer.
 * Two A records under one name are not a repeat, they are round robin.
 */
export function staticEntryKey(type: string, name: string, value: string): string {
    return `${type.toUpperCase()} ${listEntryKey(name)} ${listEntryKey(value)}`;
}

/** The key of what a person typed, the same way a stored entry's is read. */
export function staticInputKey(input: StaticEntryInput): string {
    return staticEntryKey(
        input.type,
        input.name,
        input.type === "CNAME" ? input.cname : input.address
    );
}

/** The fields of a static entry as the router takes them. */
export function staticFields(input: StaticEntryInput): Record<string, string> {
    return {
        name: input.name,
        type: input.type,
        ttl: `${input.ttl}s`,
        comment: input.comment,
        ...(input.type === "CNAME" ? { cname: input.cname } : { address: input.address })
    };
}

/* -------------------------------------------------------------------- cache */

export interface CacheRow {
    readonly name: string;
    readonly type: string;
    readonly data: string;
    readonly ttl: number | null;
}

export interface CachePage {
    readonly rows: CacheRow[];
    /** Rows in the whole cache, and in the part that matches the search. */
    readonly total: number;
    readonly matching: number;
}

export function pageCache(records: readonly RosRecord[], search: string): CachePage {
    const rows = records.map<CacheRow>((one) => ({
        name: one.name ?? "",
        type: one.type ?? "",
        data: one.data ?? "",
        ttl: durationSeconds(one.ttl)
    }));
    const needle = search.trim().toLowerCase();
    const found = needle
        ? rows.filter((row) => `${row.name} ${row.data}`.toLowerCase().includes(needle))
        : rows;
    return {
        rows: found
            .sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type))
            .slice(0, CACHE_PAGE),
        total: rows.length,
        matching: found.length
    };
}

export const cacheQuerySchema = z.object({
    routerId: z.string().uuid(),
    search: z.string().trim().max(100).default("")
});

/* ------------------------------------------------------------ forcing DNS */

export interface LanNetwork {
    readonly id: string;
    readonly name: string;
    readonly cidr: string;
    /** The router's own address on this network: where the DNS is sent. */
    readonly gateway: string;
    /** Polaris holds its own address on this network (a leg). */
    readonly legged?: boolean;
}

export const FORCE_PREFIX = "polaris:dns-force:";
const FORCE_COMMENT = /^polaris:dns-force:([a-z0-9-]+):(udp|tcp)$/;

/** The networks a router has, from the ones Polaris plans or else from its DHCP servers. */
export function lanNetworks(
    planned: readonly LanNetwork[],
    dhcpNetworks: readonly RosRecord[]
): LanNetwork[] {
    if (planned.length > 0) return [...planned];
    return dhcpNetworks.flatMap((one) => {
        const cidr = one.address ?? "";
        const gateway = one.gateway ?? "";
        if (!/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(cidr) || !isIpv4(gateway)) return [];
        return [{ id: cidr.replace(/[./]/g, "-"), name: cidr, cidr, gateway }];
    });
}

/** The two NAT rules (udp and tcp) that send a network's port 53 to the router. */
export function forceRules(networks: readonly LanNetwork[]): Record<string, string>[] {
    return networks.flatMap((net) =>
        (["udp", "tcp"] as const).map((protocol) => ({
            chain: "dstnat",
            action: "dst-nat",
            protocol,
            "dst-port": "53",
            "src-address": net.cidr,
            "dst-address": `!${net.gateway}`,
            "to-addresses": net.gateway,
            "to-ports": "53",
            comment: `${FORCE_PREFIX}${net.id}:${protocol}`
        }))
    );
}

/** The networks whose DNS is forced, from the router's NAT rules. */
export function forcedNetworkIds(nat: readonly RosRecord[]): string[] {
    const ids = new Set<string>();
    for (const rule of nat) {
        const match = FORCE_COMMENT.exec(rule.comment ?? "");
        if (match && !bool(rule.disabled)) ids.add(match[1]!);
    }
    return [...ids];
}

const SAME = [
    "chain",
    "action",
    "protocol",
    "dst-port",
    "src-address",
    "dst-address",
    "to-addresses",
    "to-ports"
] as const;

/**
 * What to add and remove so the router's forcing rules are exactly `wanted`: a
 * rule that is there and unchanged stays, so applying twice changes nothing.
 */
export function planForce(
    existing: readonly RosRecord[],
    wanted: readonly Record<string, string>[]
): { add: Record<string, string>[]; remove: string[] } {
    const mine = existing.filter((one) => (one.comment ?? "").startsWith(FORCE_PREFIX));
    const have = new Map<string, RosRecord>();
    const remove: string[] = [];
    for (const rule of mine) {
        const key = rule.comment!;
        if (have.has(key) || !FORCE_COMMENT.test(key) || !rule[".id"]) {
            if (rule[".id"]) remove.push(rule[".id"]);
            continue;
        }
        have.set(key, rule);
    }
    const keep = new Set<string>();
    const add: Record<string, string>[] = [];
    for (const rule of wanted) {
        const found = have.get(rule.comment!);
        if (found && !bool(found.disabled) && SAME.every((field) => found[field] === rule[field]))
            keep.add(rule.comment!);
        else add.push(rule);
    }
    for (const [key, rule] of have) if (!keep.has(key)) remove.push(rule[".id"]!);
    return { add, remove };
}

/* ------------------------------------------------- forcing the Polaris filter */

export const FILTER_PREFIX = "polaris:dns-filter:";
const FILTER_COMMENT = /^polaris:dns-filter:([a-z0-9-]+):[a-z0-9.-]+$/;

/** Rules that answer for the filter while it is down: the watch turns them on. */
export const FALLBACK_PREFIX = "polaris:dns-fallback:";
const isFallback = (rule: { comment?: string }) =>
    (rule.comment ?? "").startsWith(FALLBACK_PREFIX);
/** A rule Polaris wrote for the filter, its fallback included. */
export const isFilterOwned = (rule: { comment?: string }) =>
    (rule.comment ?? "").startsWith(FILTER_PREFIX) || isFallback(rule);

/** The public resolvers a device would reach over HTTPS to get round the filter. */
export const ENCRYPTED_RESOLVERS: readonly string[] = [
    ...new Set(
        DNS_UPSTREAM_PRESETS.flatMap((one) => [...one.bootstrap, ...one.servers]).filter(isIpv4)
    )
];

export interface FilterForce {
    readonly nat: Record<string, string>[];
    readonly filter: Record<string, string>[];
    readonly watch: Record<string, string>[];
}

function inSubnet(cidr: string, address: string): boolean {
    const [base = "", bits = "32"] = cidr.split("/");
    const number = (ip: string) => ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
    const size = 2 ** (32 - Number(bits));
    return Math.floor(number(base) / size) === Math.floor(number(address) / size);
}

/** The name the router's watch asks the filter for (RFC 2606: always has an address). */
export const FILTER_WATCH_NAME = "example.net";

/**
 * Whether this router can watch the filter with a DNS question (RouterOS 7.16 or
 * later). An older release only sees TCP, so a filter that stopped answering over
 * UDP would leave the network without DNS; an unreadable version counts as older.
 */
export function filterWatchSupported(version: string): boolean {
    const match = /^(\d+)\.(\d+)/.exec(version);
    if (!match) return false;
    const major = Number(match[1]);
    return major > 7 || (major === 7 && Number(match[2]) >= 16);
}

/**
 * What sends a network's DNS to the Polaris filter at `address` and closes the
 * ways round it (DNS over TLS and QUIC, and HTTPS to known resolvers). The router
 * watches the filter itself and switches every one of these rules off while it
 * does not answer, so the network keeps resolving with Polaris stopped. Devices
 * that were handed the filter's address and reach it through the router are
 * answered by the router meanwhile (the fallback rules, off while it answers).
 * A device on the filter's own network reaches it without the router, and falls
 * back on the second server its lease carries.
 *
 * The watch asks the filter a real DNS question, so these rules are only for a
 * router `filterWatchSupported` accepts.
 */
export function filterRules(networks: readonly LanNetwork[], address: string): FilterForce {
    const nat: Record<string, string>[] = [];
    const filter: Record<string, string>[] = [];
    const protocols = ["udp", "tcp"] as const;
    for (const net of networks) {
        const mark = (part: string) => `${FILTER_PREFIX}${net.id}:${part}`;
        // The filter's own lookups go out untouched, from the network it lives on.
        const inside = inSubnet(net.cidr, address);
        for (const protocol of protocols) {
            const port53 = { protocol, "dst-port": "53" };
            if (inside)
                nat.push({
                    chain: "dstnat",
                    action: "accept",
                    ...port53,
                    "src-address": address,
                    comment: mark(`own-${protocol}`)
                });
            nat.push({
                chain: "dstnat",
                action: "dst-nat",
                ...port53,
                "src-address": net.cidr,
                "dst-address": `!${address}`,
                "to-addresses": address,
                "to-ports": "53",
                comment: mark(protocol)
            });
            if (!inside)
                nat.push({
                    chain: "dstnat",
                    action: "redirect",
                    ...port53,
                    "src-address": net.cidr,
                    "dst-address": address,
                    "to-ports": "53",
                    disabled: "yes",
                    comment: `${FALLBACK_PREFIX}${net.id}:${protocol}`
                });
            // Where the filter is a neighbor it would answer the device directly,
            // from an address the device never asked: answer through the router.
            if (inside || net.legged)
                nat.push({
                    chain: "srcnat",
                    action: "masquerade",
                    ...port53,
                    "src-address": net.cidr,
                    "dst-address": address,
                    comment: mark(`back-${protocol}`)
                });
        }
        const forward = (part: string, fields: Record<string, string>) =>
            filter.push({ chain: "forward", ...fields, comment: mark(part) });
        for (const protocol of protocols) {
            if (inside)
                forward(`own-${protocol}`, {
                    action: "accept",
                    protocol,
                    "dst-port": "443,853",
                    "src-address": address
                });
            forward(`to-${protocol}`, {
                action: "accept",
                protocol,
                "dst-port": protocol === "tcp" ? "53,853" : "53",
                "src-address": net.cidr,
                "dst-address": address
            });
        }
        for (const protocol of protocols) {
            const drop = { action: "drop", protocol, "src-address": net.cidr };
            forward(`dot-${protocol}`, { ...drop, "dst-port": "853" });
            for (const resolver of ENCRYPTED_RESOLVERS)
                forward(`doh-${resolver}-${protocol}`, {
                    ...drop,
                    "dst-port": "443",
                    "dst-address": resolver
                });
        }
    }
    // Only the rules not already there, so a repeated check writes nothing.
    const toggle = (menu: string, verb: "enable" | "disable", prefix = FILTER_PREFIX) =>
        `/ip firewall ${menu} ${verb} [find comment~"^${prefix}" disabled=${verb === "enable" ? "yes" : "no"}]`;
    // The router answers for the filter before the forcing rules stop, and stops after.
    const bypass = [
        toggle("nat", "enable", FALLBACK_PREFIX),
        toggle("nat", "disable"),
        toggle("filter", "disable")
    ].join(";");
    const resume = [
        toggle("nat", "disable", FALLBACK_PREFIX),
        toggle("nat", "enable"),
        toggle("filter", "enable")
    ].join(";");
    // Disabling a rule leaves what it already translated: those devices would
    // keep reaching the stopped filter until their connections timed out.
    const pattern = `${address.replaceAll(".", "[.]")}:53`;
    const forget = `/ip firewall connection remove [find dstnat=yes reply-src-address~"^${pattern}"]`;
    // Once, on the change: lookups sent straight to the filter's address before it.
    const reroute = `/ip firewall connection remove [find dst-address~"^${pattern}"]`;
    const log = (words: string) => `:log warning "polaris: ${words}"`;
    return {
        nat,
        filter,
        watch: networks.length
            ? [
                  {
                      host: FILTER_WATCH_NAME,
                      type: "dns",
                      "dns-server": address,
                      "record-type": "A",
                      interval: "10s",
                      // The default waits five minutes after a reboot.
                      "startup-delay": "10s",
                      "down-script": `${bypass};${forget};${reroute};${log("network filter down, DNS goes round it")}`,
                      "up-script": `${resume};${reroute};${log("network filter back, filtering again")}`,
                      // The scripts above run on a change only. This one brings
                      // rules written since the last change in line with it.
                      "test-script": `:if ($status = "down") do={${bypass};${forget}};:if ($status = "up") do={${resume}}`,
                      comment: `${FILTER_PREFIX}watch`
                  }
              ]
            : []
    };
}

/** The networks sent to the filter, and whether the router has that paused. */
export function filteredNetworks(nat: readonly RosRecord[]): { ids: string[]; paused: boolean } {
    const ids = new Set<string>();
    let paused = false;
    for (const rule of nat) {
        const match = FILTER_COMMENT.exec(rule.comment ?? "");
        if (!match) continue;
        ids.add(match[1]!);
        if (bool(rule.disabled)) paused = true;
    }
    return { ids: [...ids], paused };
}

/**
 * Every filter rule of one menu replaced when any of them differs: their order
 * among themselves matters, so they are never patched one by one.
 */
export function planFilter(
    existing: readonly RosRecord[],
    wanted: readonly Record<string, string>[]
): { add: Record<string, string>[]; remove: string[] } {
    const mine = existing.filter(isFilterOwned);
    const same =
        mine.length === wanted.length &&
        wanted.every((rule, at) => {
            const found = mine[at]!;
            return (
                // The watch turns the fallback on and off: its state is not a difference.
                (isFallback(rule) || !bool(found.disabled)) &&
                Object.entries(rule).every(
                    ([field, value]) => field === "disabled" || found[field] === value
                )
            );
        });
    if (same) return { add: [], remove: [] };
    return { add: [...wanted], remove: mine.flatMap((one) => (one[".id"] ? [one[".id"]] : [])) };
}

/** Whether a watch written by an earlier Polaris lacks the fallback. */
export function watchOutdated(watches: readonly RosRecord[]): boolean {
    return watches.some(
        (one) =>
            one.comment === `${FILTER_PREFIX}watch` &&
            !(one["down-script"] ?? "").includes(FALLBACK_PREFIX)
    );
}

/** "2026-12-29 10:00:00" (or "dec/29/2026 10:00:00") on the router's own clock, as ms. */
function routerTime(text: string): number | null {
    const match = /^(?:(\d{4})-(\d\d)-(\d\d)|([a-z]{3})\/(\d\d)\/(\d{4})) (\d\d):(\d\d):(\d\d)/.exec(
        text
    );
    if (!match) return null;
    const [, year, month, day, name, namedDay, namedYear, hour, minute, second] = match;
    const at = name
        ? "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(name)
        : Number(month) - 1;
    if (at < 0) return null;
    return Date.UTC(
        Number(year ?? namedYear),
        at,
        Number(day ?? namedDay),
        Number(hour),
        Number(minute),
        Number(second)
    );
}

/** What the router's watch on the filter says; null without one. `downForMs` is
 *  null when the router's times cannot be read. */
export function readFilterWatch(
    watches: readonly RosRecord[],
    clock: RosRecord
): { down: boolean; downForMs: number | null } | null {
    const watch = watches.find((one) => one.comment === `${FILTER_PREFIX}watch`);
    // Not probed yet (just written, or the router just started) says nothing.
    if (!watch || (watch.status !== "up" && watch.status !== "down")) return null;
    if (watch.status === "up") return { down: false, downForMs: null };
    const since = routerTime(watch.since ?? "");
    const now = routerTime(`${clock.date ?? ""} ${clock.time ?? ""}`);
    return {
        down: true,
        downForMs: since === null || now === null ? null : Math.max(0, now - since)
    };
}

export const forceSchema = z.object({
    routerId: z.string().uuid(),
    enabled: z.boolean(),
    /** Where the DNS is sent: the router itself, or the Polaris filter. */
    target: z.enum(["router", "filter"]).default("router"),
    /** Empty means every network. */
    networkIds: z
        .array(z.string().regex(/^[a-z0-9-]{1,40}$/))
        .max(64)
        .default([])
});
export type ForceInput = z.infer<typeof forceSchema>;

/* ------------------------------------------------------ certificate authorities */

/** Every certificate Polaris puts on a router starts with this, so a later run replaces them. */
export const CA_PREFIX = "polaris-ca-";
/** One file per this many bytes of PEM: a REST write carries a small text, not a bundle. */
export const CA_CHUNK_BYTES = 3000;

/** The certificates of a PEM bundle, each as a block of its own ending in a newline. */
export function splitPem(bundle: string): string[] {
    return [
        ...bundle.matchAll(
            /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g
        )
    ].map((one) => `${one[0].replace(/\r/g, "").trim()}\n`);
}

/** Groups certificates into texts of at most `max` bytes; one larger than that stays alone. */
export function chunkPems(pems: readonly string[], max = CA_CHUNK_BYTES): string[] {
    const chunks: string[] = [];
    let current = "";
    for (const pem of pems) {
        if (current !== "" && Buffer.byteLength(current + pem) > max) {
            chunks.push(current);
            current = "";
        }
        current += pem;
    }
    if (current !== "") chunks.push(current);
    return chunks;
}

/** One run's files carry its own mark, so what it imports is never named like an earlier run's. */
export const caFileName = (index: number, run: string) => `${CA_PREFIX}${run}-${index + 1}.pem`;

/** A SHA-256 fingerprint as hex, however it is spelled: `AB:CD...` (Node) or `abcd...` (RouterOS). */
export const fingerprintKey = (value: string | undefined) =>
    (value ?? "").replace(/[^0-9a-f]/gi, "").toLowerCase();

/**
 * What to import (the authorities the router holds under no name) and which of an
 * earlier run's certificates left the set. One whose fingerprint the router did not
 * say is kept: it cannot be told apart from one still wanted.
 */
export function planAuthorities(
    certificates: readonly RosRecord[],
    wanted: readonly { pem: string; fingerprint: string }[]
): { missing: string[]; stale: string[] } {
    const held = new Set(
        certificates.map((one) => fingerprintKey(one.fingerprint)).filter(Boolean)
    );
    const keep = new Set(wanted.map((one) => fingerprintKey(one.fingerprint)));
    return {
        missing: wanted
            .filter((one) => !held.has(fingerprintKey(one.fingerprint)))
            .map((one) => one.pem),
        stale: leftoverIds(
            certificates.filter((one) => {
                const key = fingerprintKey(one.fingerprint);
                return key !== "" && !keep.has(key);
            })
        )
    };
}

/** The ids of what an earlier run left: its certificates and files, and nothing else. */
export function leftoverIds(records: readonly RosRecord[]): string[] {
    return records.flatMap((one) =>
        (one.name ?? "").startsWith(CA_PREFIX) && one[".id"] ? [one[".id"]] : []
    );
}

/* ------------------------------------------------- handing the filter out */

/**
 * The `dns-server` a network's DHCP hands out. With `address` the filter goes
 * first, so devices ask it directly and keep their own address in its log; what
 * was there (else the router) stays behind it, so a stopped filter never leaves
 * the network without DNS. Without it, `stale` is taken out.
 */
export function handedOutDns(
    current: string,
    gateway: string,
    address: string | null,
    stale: string | null = null
): string {
    const listed = current.split(",").filter((one) => one !== "");
    const rest = listed.filter((one) => one !== address && one !== stale);
    if (address) return [address, ...(rest.length ? rest : [gateway])].join(",");
    if (rest.length === listed.length) return current;
    return rest.length ? rest.join(",") : gateway;
}

/** The filter address the router's rules send DNS to, and the networks they cover. */
export function filterTarget(
    nat: readonly RosRecord[]
): { address: string; ids: ReadonlySet<string> } | null {
    const rule = nat.find(
        (one) => one.action === "dst-nat" && (one.comment ?? "").startsWith(FILTER_PREFIX)
    );
    const address = rule?.["to-addresses"];
    return address ? { address, ids: new Set(filteredNetworks(nat).ids) } : null;
}
