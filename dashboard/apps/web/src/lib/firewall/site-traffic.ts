/**
 * What passed through one protected site, folded out of the edge's access log.
 *
 * The edge already writes every request with the router that answered it, and a site's
 * router is named from its id (`polaris-app-site-<id>`, see `site-routes.ts`), so the
 * log is keyed by the site without a second write per request. Pure: given the parsed
 * entries and a window, produce the summary; reading the log is `site-traffic-service`.
 */

import { SITE_ROUTE_PREFIX } from "./protected-site";

/** The parts of a log entry the summary reads. */
export interface SiteLogEntry {
    readonly time: string | null;
    readonly ip: string;
    readonly path: string;
    readonly status: number;
    readonly router: string | null;
}

export interface SiteTopEntry {
    readonly value: string;
    readonly count: number;
}

export interface SiteTrafficPoint {
    /** Bucket start, epoch ms. */
    readonly t: number;
    readonly requests: number;
    readonly blocked: number;
}

export interface SiteTraffic {
    readonly from: number;
    readonly to: number;
    readonly total: number;
    /** Answered 403 at the edge: the firewall's signature (a site that returns 403 of
     *  its own accord counts too, which the screen says). */
    readonly blocked: number;
    readonly series: readonly SiteTrafficPoint[];
    readonly topPaths: readonly SiteTopEntry[];
    readonly topBlockedPaths: readonly SiteTopEntry[];
    /** ISO 3166-1 alpha-2 codes, most requests first; addresses with no known country
     *  are counted under `unknown`. */
    readonly topCountries: readonly SiteTopEntry[];
    readonly unknownCountry: number;
}

/** The router name the edge logs for a site, without its provider suffix. */
export function siteRouterName(siteId: string): string {
    return `polaris-app-${SITE_ROUTE_PREFIX}${siteId}`;
}

/**
 * Whether a log entry was answered by this site's router. The plain-HTTP router
 * (`-http`) only redirects to HTTPS and is not traffic; the others (the site itself
 * and its path scopes) are. The id is the whole name, so one site's id never matches
 * another's as a prefix.
 */
export function belongsToSite(entry: Pick<SiteLogEntry, "router">, siteId: string): boolean {
    if (!entry.router) return false;
    const name = entry.router.split("@", 1)[0] ?? "";
    const own = siteRouterName(siteId);
    return name === own || name.startsWith(`${own}-path-`);
}

const TOP_N = 8;

function top(counts: Map<string, number>): SiteTopEntry[] {
    return [...counts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
        .slice(0, TOP_N);
}

function bump(counts: Map<string, number>, key: string): void {
    counts.set(key, (counts.get(key) ?? 0) + 1);
}

/**
 * Summarize one site's traffic over [from, to) into `buckets` points plus the
 * breakdowns. `country` maps an address to its country code (or null); it is a
 * parameter so the fold stays free of the geolocation database.
 */
export function summarizeSiteTraffic(
    entries: readonly SiteLogEntry[],
    siteId: string,
    from: number,
    to: number,
    country: (ip: string) => string | null,
    buckets = 48
): SiteTraffic {
    const count = Math.max(1, Math.min(Math.floor(buckets), 200));
    const empty: SiteTraffic = {
        from,
        to,
        total: 0,
        blocked: 0,
        series: [],
        topPaths: [],
        topBlockedPaths: [],
        topCountries: [],
        unknownCountry: 0
    };
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return empty;
    const width = (to - from) / count;
    const series = Array.from({ length: count }, (_, index) => ({
        t: Math.round(from + index * width),
        requests: 0,
        blocked: 0
    }));
    const paths = new Map<string, number>();
    const blockedPaths = new Map<string, number>();
    const countries = new Map<string, number>();
    let total = 0;
    let blocked = 0;
    let unknown = 0;
    for (const entry of entries) {
        if (!entry.time || !belongsToSite(entry, siteId)) continue;
        const at = Date.parse(entry.time);
        if (!Number.isFinite(at) || at < from || at >= to) continue;
        const slot = series[Math.min(count - 1, Math.floor((at - from) / width))]!;
        total += 1;
        slot.requests += 1;
        bump(paths, entry.path);
        const code = entry.ip === "-" ? null : country(entry.ip);
        if (code) bump(countries, code);
        else unknown += 1;
        if (entry.status === 403) {
            blocked += 1;
            slot.blocked += 1;
            bump(blockedPaths, entry.path);
        }
    }
    return {
        from,
        to,
        total,
        blocked,
        series,
        topPaths: top(paths),
        topBlockedPaths: top(blockedPaths),
        topCountries: top(countries),
        unknownCountry: unknown
    };
}
