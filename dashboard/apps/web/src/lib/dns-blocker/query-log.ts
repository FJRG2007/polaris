/**
 * The DNS server's query log, read back: the days a range covers, parsed into
 * rows and folded into the numbers and series the screen shows.
 *
 * The engine writes one tab-separated line per lookup (Blocky's `csv` query
 * log): time, client address, client names, duration in ms, reason, name asked
 * for, answer, return code, response type, query type, instance. One file per
 * UTC day. Pure, so the parsing and the sums can be asserted without a
 * container; client-safe for the types and the schemas.
 */

import { z } from "zod";
import { DNS_CHECK_NAME, normalizeDnsRule, dnsBaseList } from "./settings";
import { FILTER_WATCH_NAME } from "@/lib/router/equipment/ros-dns";

/** Where the engine writes its query log inside the container. */
export const QUERY_LOG_DIR = "/logs";

/** How many rows one page of the log holds. */
export const QUERY_LOG_ROWS = 100;
/** How far back the log pages: older lookups are still in the numbers. */
export const QUERY_LOG_PAGES = 50;

/** How many names a top list holds. */
export const TOP_COUNT = 10;
/** How many devices the activity chart draws, the busiest first. */
export const CLIENT_SERIES = 4;

/** Distinct names or devices one read keeps a count for. Past it, a new name
 *  is still in the totals but not in a top list - which only the busiest reach. */
const DISTINCT_MAX = 100_000;
/** Devices one read keeps a timeline for. */
const SERIES_CLIENTS_MAX = 512;

/** Bytes of the newest lookups the live view reads, under the 16 KiB the
 *  runtime returns from one command. */
export const TAIL_BYTES = 12_000;
/** Rows the live view shows. */
export const TAIL_ROWS = 50;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The ranges the screen offers, each with the width of one bar. */
export const DNS_RANGES = {
    "24h": { spanMs: DAY, bucketMs: 10 * MINUTE },
    "7d": { spanMs: 7 * DAY, bucketMs: HOUR },
    "30d": { spanMs: 30 * DAY, bucketMs: 6 * HOUR }
} as const;
export type DnsRange = keyof typeof DNS_RANGES;
export const DNS_RANGE_IDS = Object.keys(DNS_RANGES) as DnsRange[];

/** How many days of log a range needs kept. */
export function rangeDays(range: DnsRange): number {
    return DNS_RANGES[range].spanMs / DAY;
}

/** The file one UTC day's lookups are written to. */
export function queryLogPath(day: Date): string {
    return `${QUERY_LOG_DIR}/${day.toISOString().slice(0, 10)}_ALL.log`;
}

export interface QueryWindow {
    readonly from: number;
    readonly to: number;
    readonly bucketMs: number;
    /** Every UTC day the window touches, oldest first. */
    readonly days: readonly Date[];
}

/** The window a range covers at `now`, its end on the next bar's edge. Pure. */
export function rangeWindow(range: DnsRange, now: number): QueryWindow {
    const { spanMs, bucketMs } = DNS_RANGES[range];
    const to = Math.ceil((now + 1) / bucketMs) * bucketMs;
    const from = to - spanMs;
    const days: Date[] = [];
    for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) days.push(new Date(day));
    return { from, to, bucketMs, days };
}

export type QueryOutcome = "blocked" | "allowed";

export interface QueryRow {
    /** As written, in the container's clock (UTC). */
    readonly time: string;
    /** The same, in milliseconds since the epoch; NaN when unreadable. */
    readonly at: number;
    readonly client: string;
    /** The device's name, when the engine learned one. */
    readonly clientName: string;
    readonly domain: string;
    readonly type: string;
    readonly outcome: QueryOutcome;
    readonly reason: string;
    readonly durationMs: number;
    /** Who answered: an upstream resolver's address, or `cache`, `local`,
     *  `blocked` or `other`. */
    readonly via: string;
    /** The category whose list blocked it, when one did. */
    readonly list: string;
}

export interface NameCount {
    readonly name: string;
    readonly count: number;
}

export interface QueryClient {
    readonly address: string;
    readonly name: string;
}

/** A device as the log has seen it over a range. */
export interface SeenDevice {
    readonly address: string;
    /** The name the router reported for it, or "". */
    readonly name: string;
    readonly queries: number;
    readonly blocked: number;
    /** First and last lookup in the range, epoch ms. */
    readonly first: number;
    readonly last: number;
}

/** How many devices the network view lists, busiest first. */
export const SEEN_DEVICES_MAX = 500;

export interface QueryTimeline {
    readonly from: number;
    readonly bucketMs: number;
    readonly allowed: readonly number[];
    readonly blocked: readonly number[];
}

export interface ClientSeries {
    readonly client: string;
    readonly name: string;
    readonly counts: readonly number[];
}

export interface QueryStats {
    readonly queries: number;
    readonly blocked: number;
    /** Share of lookups blocked, 0-100, one decimal. */
    readonly blockedPercent: number;
    readonly timeline: QueryTimeline;
    readonly clientSeries: readonly ClientSeries[];
    readonly queryTypes: readonly NameCount[];
    readonly destinations: readonly NameCount[];
    readonly blockedBy: readonly NameCount[];
    readonly topPermitted: readonly NameCount[];
    readonly topBlocked: readonly NameCount[];
    readonly topClients: readonly NameCount[];
    readonly topBlockedClients: readonly NameCount[];
    readonly clients: readonly QueryClient[];
}

export interface QueryPage {
    readonly rows: readonly QueryRow[];
    readonly page: number;
    readonly hasMore: boolean;
}

export const queryFilterSchema = z.object({
    search: z.string().trim().toLowerCase().max(253).default(""),
    outcome: z.enum(["all", "blocked", "allowed"]).default("all"),
    client: z.string().trim().max(64).default(""),
    type: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{0,10}$/)
        .default(""),
    range: z.enum(DNS_RANGE_IDS as [DnsRange, ...DnsRange[]]).default("24h"),
    page: z
        .number()
        .int()
        .min(0)
        .max(QUERY_LOG_PAGES - 1)
        .default(0)
});

export type QueryFilter = z.infer<typeof queryFilterSchema>;

/** Who answered a lookup, from its response type and reason. */
function viaOf(responseType: string, reason: string): string {
    if (responseType === "BLOCKED" || responseType === "REBIND") return "blocked";
    if (responseType === "CACHED") return "cache";
    if (["CUSTOMDNS", "HOSTSFILE", "SPECIAL", "NOTFQDN"].includes(responseType)) return "local";
    const upstream = /^(?:RESOLVED|CONDITIONAL) \((.+)\)$/.exec(reason)?.[1];
    return upstream ?? "other";
}

/** Blocky's time cell, `2026-10-18 10:00:00`, read as UTC. */
function timeOf(time: string): number {
    return Date.parse(`${time.trim().replace(" ", "T")}Z`);
}

const LOOPBACK = /^(?:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1)$/;

/** One line of the log, or null for a line that is not one. */
export function parseQueryLine(line: string): QueryRow | null {
    const cells = line.split("\t");
    if (cells.length < 10) return null;
    const [time, client, names, duration, reason, question, , , responseType, type] = cells;
    if (!time || !client || !question) return null;
    // Asked from inside the engine's own container - Polaris checking a name
    // for "Is this name blocked?" - never by a device on the network.
    if (LOOPBACK.test(client)) return null;
    const domain = question.replace(/\.$/, "").toLowerCase();
    // Polaris asking whether blocking is on: not a lookup anybody made.
    if (domain === DNS_CHECK_NAME) return null;
    // A router's watch on the filter, asked every few seconds.
    if (domain === FILTER_WATCH_NAME) return null;
    const name = (names ?? "").split(";")[0]?.trim().replace(/\.$/, "") ?? "";
    const response = responseType ?? "";
    const why = reason ?? "";
    return {
        time,
        at: timeOf(time),
        client,
        clientName: name && name !== client ? name : "",
        domain,
        type: type ?? "",
        // REBIND is the engine refusing a public name that answers with a
        // private address: a block too, for the reader.
        outcome: response === "BLOCKED" || response === "REBIND" ? "blocked" : "allowed",
        reason: why,
        durationMs: Number.parseInt(duration ?? "", 10) || 0,
        via: viaOf(response, why),
        list: dnsBaseList(/^BLOCKED \((.+)\)$/.exec(why)?.[1] ?? "")
    };
}

/** Whether a row is one the log is filtered to (the range is the window's). */
export function rowMatches(row: QueryRow, filter: Omit<QueryFilter, "range" | "page">): boolean {
    if (filter.outcome !== "all" && row.outcome !== filter.outcome) return false;
    if (filter.client && row.client !== filter.client) return false;
    if (filter.type && row.type !== filter.type) return false;
    return !filter.search || row.domain.includes(filter.search);
}

function ranked(counts: Map<string, number>, limit = TOP_COUNT): NameCount[] {
    return [...counts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, limit)
        .map(([name, count]) => ({ name, count }));
}

function bump(counts: Map<string, number>, key: string, by = 1): void {
    const held = counts.get(key);
    if (held !== undefined) counts.set(key, held + by);
    else if (counts.size < DISTINCT_MAX) counts.set(key, by);
}

/** Rows one read keeps for the log's pages: one past the last page says
 *  whether there is an older one. */
export const QUERY_ROWS_KEPT = QUERY_LOG_PAGES * QUERY_LOG_ROWS + 1;

/**
 * A string of its own rather than a piece of the text it was cut from: a key
 * kept for a day must not keep the whole chunk of the file it came out of.
 */
function own(text: string): string {
    return text.length > 12 ? (JSON.parse(JSON.stringify(text)) as string) : text;
}

function count(counts: Map<string, number>, key: string): void {
    const held = counts.get(key);
    if (held !== undefined) counts.set(key, held + 1);
    else if (counts.size < DISTINCT_MAX) counts.set(own(key), 1);
}

/**
 * One bar's lookups added up, unfiltered, as `QueryLogReader` adds them: what a
 * reader that follows a growing file keeps instead of the lines, so the window
 * can move on by a bar without the files being read again.
 */
export class QueryBar {
    public queries = 0;
    public blocked = 0;
    public readonly types = new Map<string, number>();
    public readonly destinations = new Map<string, number>();
    public readonly clients = new Map<string, number>();
    public readonly seen = new Map<string, { first: number; last: number }>();
    public readonly names = new Map<string, string>();
    public readonly lists = new Map<string, number>();
    public readonly permitted = new Map<string, number>();
    public readonly blockedDomains = new Map<string, number>();
    public readonly blockedClients = new Map<string, number>();
    private sealed = false;

    public constructor(public readonly start: number) {}

    public add(row: QueryRow): void {
        this.queries += 1;
        count(this.types, row.type || "?");
        count(this.destinations, row.via);
        count(this.clients, row.client);
        const seen = this.seen.get(row.client);
        if (seen) {
            seen.first = Math.min(seen.first, row.at);
            seen.last = Math.max(seen.last, row.at);
        } else if (this.seen.size < DISTINCT_MAX)
            this.seen.set(own(row.client), { first: row.at, last: row.at });
        if (
            row.clientName &&
            this.names.size < DISTINCT_MAX &&
            this.names.get(row.client) !== row.clientName
        )
            this.names.set(own(row.client), own(row.clientName));
        if (row.outcome === "blocked") {
            this.blocked += 1;
            count(this.blockedDomains, row.domain);
            count(this.blockedClients, row.client);
            if (row.list) count(this.lists, row.list);
        } else count(this.permitted, row.domain);
    }

    /** A bar the window has moved past keeps only its busiest `limit` names of
     *  each domain list: a name past them there is too rare to reach a top list,
     *  and every other bar of the day would otherwise hold its own copy. */
    public seal(limit: number): void {
        if (this.sealed) return;
        this.sealed = true;
        for (const counts of [this.permitted, this.blockedDomains]) {
            if (counts.size <= limit) continue;
            const kept = [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit);
            counts.clear();
            for (const [key, by] of kept) counts.set(key, by);
        }
    }
}

/**
 * Folds lines in as they arrive, so no day's file is ever held whole. Every
 * lookup inside the window counts toward the numbers; only the rows that match
 * the filter are kept, and only as many as the last page needs, so one read
 * answers every page.
 */
export class QueryLogReader {
    private queries = 0;
    private blocked = 0;
    private readonly buckets: number;
    private readonly allowedBars: number[];
    private readonly blockedBars: number[];
    private readonly perClient = new Map<string, number[]>();
    private readonly types = new Map<string, number>();
    private readonly destinations = new Map<string, number>();
    private readonly lists = new Map<string, number>();
    private readonly permitted = new Map<string, number>();
    private readonly blockedDomains = new Map<string, number>();
    private readonly clients = new Map<string, number>();
    private readonly blockedClients = new Map<string, number>();
    private readonly names = new Map<string, string>();
    private readonly seen = new Map<string, { first: number; last: number }>();
    private readonly rows: QueryRow[] = [];
    private readonly keep = QUERY_ROWS_KEPT;

    public constructor(
        private readonly filter: Omit<QueryFilter, "page">,
        private readonly window: QueryWindow
    ) {
        this.buckets = Math.round((window.to - window.from) / window.bucketMs);
        this.allowedBars = new Array<number>(this.buckets).fill(0);
        this.blockedBars = new Array<number>(this.buckets).fill(0);
    }

    public add(line: string): void {
        const row = parseQueryLine(line);
        if (!row || !(row.at >= this.window.from && row.at < this.window.to)) return;
        const bar = Math.floor((row.at - this.window.from) / this.window.bucketMs);
        this.queries += 1;
        bump(this.types, row.type || "?");
        bump(this.destinations, row.via);
        bump(this.clients, row.client);
        const seen = this.seen.get(row.client);
        if (seen) {
            seen.first = Math.min(seen.first, row.at);
            seen.last = Math.max(seen.last, row.at);
        } else if (this.seen.size < DISTINCT_MAX)
            this.seen.set(row.client, { first: row.at, last: row.at });
        if (row.clientName && this.names.size < DISTINCT_MAX)
            this.names.set(row.client, row.clientName);
        let series = this.perClient.get(row.client);
        if (!series && this.perClient.size < SERIES_CLIENTS_MAX) {
            series = new Array<number>(this.buckets).fill(0);
            this.perClient.set(row.client, series);
        }
        if (series) series[bar] = (series[bar] ?? 0) + 1;
        if (row.outcome === "blocked") {
            this.blocked += 1;
            this.blockedBars[bar] = (this.blockedBars[bar] ?? 0) + 1;
            bump(this.blockedDomains, row.domain);
            bump(this.blockedClients, row.client);
            if (row.list) bump(this.lists, row.list);
        } else {
            this.allowedBars[bar] = (this.allowedBars[bar] ?? 0) + 1;
            bump(this.permitted, row.domain);
        }
        this.keepRow(row);
    }

    private keepRow(row: QueryRow): void {
        if (!rowMatches(row, this.filter)) return;
        this.rows.push(row);
        // The files are oldest first: keep only the newest rows the page needs.
        if (this.rows.length > this.keep * 2) this.rows.splice(0, this.rows.length - this.keep);
    }

    /** A bar added up elsewhere, folded in as if its lines had been added: the
     *  same numbers, for a bar inside the window. */
    public addBar(bar: QueryBar): void {
        if (!(bar.start >= this.window.from && bar.start < this.window.to)) return;
        const at = Math.floor((bar.start - this.window.from) / this.window.bucketMs);
        this.queries += bar.queries;
        this.blocked += bar.blocked;
        this.allowedBars[at] = (this.allowedBars[at] ?? 0) + bar.queries - bar.blocked;
        this.blockedBars[at] = (this.blockedBars[at] ?? 0) + bar.blocked;
        const fold = (into: Map<string, number>, from: Map<string, number>) => {
            for (const [key, count] of from) bump(into, key, count);
        };
        fold(this.types, bar.types);
        fold(this.destinations, bar.destinations);
        fold(this.clients, bar.clients);
        fold(this.lists, bar.lists);
        fold(this.permitted, bar.permitted);
        fold(this.blockedDomains, bar.blockedDomains);
        fold(this.blockedClients, bar.blockedClients);
        for (const [client, { first, last }] of bar.seen) {
            const seen = this.seen.get(client);
            if (seen) {
                seen.first = Math.min(seen.first, first);
                seen.last = Math.max(seen.last, last);
            } else if (this.seen.size < DISTINCT_MAX) this.seen.set(client, { first, last });
        }
        for (const [client, name] of bar.names)
            if (this.names.size < DISTINCT_MAX) this.names.set(client, name);
        for (const [client, count] of bar.clients) {
            let series = this.perClient.get(client);
            if (!series && this.perClient.size < SERIES_CLIENTS_MAX) {
                series = new Array<number>(this.buckets).fill(0);
                this.perClient.set(client, series);
            }
            if (series) series[at] = (series[at] ?? 0) + count;
        }
    }

    /** Rows read elsewhere, oldest first, kept for the pages as `add` keeps them. */
    public addRows(rows: readonly QueryRow[]): void {
        for (const row of rows)
            if (row.at >= this.window.from && row.at < this.window.to) this.keepRow(row);
    }

    public stats(): QueryStats {
        const label = (client: string) => this.names.get(client) ?? "";
        return {
            queries: this.queries,
            blocked: this.blocked,
            blockedPercent:
                this.queries > 0 ? Math.round((this.blocked / this.queries) * 1000) / 10 : 0,
            timeline: {
                from: this.window.from,
                bucketMs: this.window.bucketMs,
                allowed: this.allowedBars,
                blocked: this.blockedBars
            },
            clientSeries: ranked(this.clients, CLIENT_SERIES)
                .filter((item) => this.perClient.has(item.name))
                .map((item) => ({
                    client: item.name,
                    name: label(item.name),
                    counts: this.perClient.get(item.name) ?? []
                })),
            queryTypes: ranked(this.types, 12),
            destinations: ranked(this.destinations, 12),
            blockedBy: ranked(this.lists, 12),
            topPermitted: ranked(this.permitted),
            topBlocked: ranked(this.blockedDomains),
            topClients: ranked(this.clients),
            topBlockedClients: ranked(this.blockedClients),
            clients: [...this.clients.keys()]
                .sort()
                .slice(0, 500)
                .map((address) => ({ address, name: label(address) }))
        };
    }

    /** Every device in the range, busiest first, bounded. Not part of `stats`,
     *  which every refresh of the screen carries. */
    public devices(limit = SEEN_DEVICES_MAX): SeenDevice[] {
        return ranked(this.clients, limit).map(({ name: address, count }) => {
            const seen = this.seen.get(address);
            return {
                address,
                name: this.names.get(address) ?? "",
                queries: count,
                blocked: this.blockedClients.get(address) ?? 0,
                first: seen?.first ?? 0,
                last: seen?.last ?? 0
            };
        });
    }

    /** One page of matching rows, newest first. */
    public page(page: number): QueryPage {
        const newest = this.rows.slice(-this.keep).reverse();
        const start = page * QUERY_LOG_ROWS;
        return {
            rows: newest.slice(start, start + QUERY_LOG_ROWS),
            page,
            hasMore: newest.length > start + QUERY_LOG_ROWS
        };
    }
}

/**
 * The live view: the newest lookups in the last `TAIL_BYTES` of today's file,
 * newest first. The read starts mid-line unless it holds the whole file, so
 * the first line is dropped then.
 */
export function parseTail(
    text: string,
    whole: boolean,
    filter: Omit<QueryFilter, "range" | "page">
): QueryRow[] {
    const lines = text.split("\n");
    if (!whole) lines.shift();
    const rows: QueryRow[] = [];
    for (let at = lines.length - 1; at >= 0 && rows.length < TAIL_ROWS; at -= 1) {
        const row = parseQueryLine(lines[at] ?? "");
        if (row && rowMatches(row, filter)) rows.push(row);
    }
    return rows;
}

/** What the engine's metrics say about its lists. */
export interface EngineMetrics {
    /** Names on each category's lists, as loaded. */
    readonly lists: readonly NameCount[];
    /** Every name on a list, summed. */
    readonly listed: number;
    /** When the lists were last loaded, ms since the epoch. */
    readonly lastRefresh: number | null;
    readonly failedDownloads: number;
}

const METRIC = /^([a-z_]+)(?:\{([^}]*)\})?\s+(\S+)/;

/** The Prometheus text the engine answers `/metrics` with, read for its lists. Pure. */
export function parseEngineMetrics(text: string): EngineMetrics {
    const lists: NameCount[] = [];
    let lastRefresh: number | null = null;
    let failedDownloads = 0;
    for (const line of text.split("\n")) {
        const match = METRIC.exec(line.trim());
        if (!match) continue;
        const [, name, labels = "", raw = ""] = match;
        const value = Number(raw);
        if (!Number.isFinite(value)) continue;
        if (name === "blocky_denylist_cache_entries") {
            const group = /group="([^"]*)"/.exec(labels)?.[1];
            // A device group's own copy of a list holds the same names: counted once.
            if (group && group === dnsBaseList(group)) lists.push({ name: group, count: value });
        } else if (name === "blocky_last_list_group_refresh_timestamp_seconds" && value > 0) {
            lastRefresh = value * 1000;
        } else if (name === "blocky_failed_downloads_total") {
            failedDownloads = value;
        }
    }
    lists.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    return {
        lists,
        listed: lists.reduce((sum, item) => sum + item.count, 0),
        lastRefresh,
        failedDownloads
    };
}

/** Blocky's `blocking status` sentence, read into a state. */
export function parseBlockingStatus(output: string): {
    enabled: boolean;
    secondsLeft: number | null;
} {
    if (/blocking enabled/i.test(output)) return { enabled: true, secondsLeft: null };
    const seconds = /for (\d+) seconds/i.exec(output)?.[1];
    return { enabled: false, secondsLeft: seconds ? Number.parseInt(seconds, 10) : null };
}

/** How long a pause may be asked for, in seconds; 0 is until it is resumed. */
export const pauseSchema = z.object({
    seconds: z
        .number()
        .int()
        .min(0)
        .max(24 * 60 * 60)
});

/** A name from the log put on the allow or the block list. */
export const ruleFromLogSchema = z.object({
    domain: z.string().transform((value, ctx) => {
        const rule = normalizeDnsRule(value);
        if (!rule || rule.startsWith("/")) {
            ctx.addIssue({ code: "custom", message: "invalidRule" }); // i18n-ignore a key the screen says
            return z.NEVER;
        }
        return rule;
    }),
    list: z.enum(["allow", "deny"])
});

/** A name to ask the engine about: one plain host name, not a wildcard or a pattern. */
export const lookupSchema = z.object({
    domain: z.string().transform((value, ctx) => {
        const rule = normalizeDnsRule(value);
        if (!rule || rule.startsWith("/") || rule.startsWith("*.") || rule.endsWith(".*")) {
            ctx.addIssue({ code: "custom", message: "invalidName" }); // i18n-ignore a key the screen says
            return z.NEVER;
        }
        return rule;
    })
});

/** What the engine's query API answers (`POST /api/query`, api.QueryResult). */
const queryResultSchema = z.object({
    reason: z.string(),
    response: z.string(),
    responseType: z.string(),
    returnCode: z.string()
});

/** The engine's answer for one name, as the screen says it. */
export interface DnsLookup {
    readonly domain: string;
    readonly outcome: QueryOutcome;
    /** Who answered, as in the log: `blocked`, `cache`, `local`, an upstream, or `other`. */
    readonly via: string;
    /** The list that blocked it, when one did. */
    readonly list: string;
    /** The answer itself, e.g. `A (93.184.215.14)`. */
    readonly response: string;
    readonly returnCode: string;
    readonly reason: string;
}

/** The query API's JSON read into a lookup, or null when it is not that shape. */
export function parseLookup(domain: string, output: string): DnsLookup | null {
    let json: unknown;
    try {
        json = JSON.parse(output);
    } catch {
        return null;
    }
    const parsed = queryResultSchema.safeParse(json);
    if (!parsed.success) return null;
    const { reason, response, responseType, returnCode } = parsed.data;
    const blocked = responseType === "BLOCKED" || responseType === "REBIND";
    return {
        domain,
        outcome: blocked ? "blocked" : "allowed",
        via: viaOf(responseType, reason),
        list: dnsBaseList(/^BLOCKED \((.+)\)$/.exec(reason)?.[1] ?? ""),
        response,
        returnCode,
        reason
    };
}
