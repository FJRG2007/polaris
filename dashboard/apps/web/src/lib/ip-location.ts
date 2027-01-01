/**
 * Where an IP address is: the one engine behind every location Polaris reads.
 *
 * - `countryOf(ip)` is synchronous and in memory, from a DB-IP "IP to Country Lite"
 *   database (CC BY 4.0, monthly) that Polaris fetches by itself into the data folder.
 *   It never waits on a disk or a network, so recording a visit or deciding a request
 *   costs nothing, and the address goes nowhere.
 * - `locate(ip)` is the whole answer, country down to city, region, time zone, network
 *   and (from Dymo) the spot: the database cache first, then Dymo when the operator gave
 *   it a key, then the local file for the country, then the free providers in turn.
 *   Calls for the same address already in flight share one lookup.
 *
 * Resolving a public address with `locate` can send it to a third party (Dymo or a free
 * provider) - inherent to IP geolocation without a local city database. The allow
 * decision (`geoAllowedForIp`) fails open on an unknown location so a provider outage
 * cannot lock out otherwise-authorized users; pair a geo rule with an IP allowlist for a
 * hard boundary. Private and reserved addresses are never looked up. Node runtime
 * (Prisma and fetch).
 *
 * Geofeeds come first. A network that publishes where its own ranges are (RFC 8805) knows
 * better than any third-party database, and the networks worth listing are the ones the
 * databases get wrong: carrier-grade NAT and satellite ISPs, whose addresses sit at a
 * ground station or in another country. Feeds are fetched through the SSRF-safe fetch,
 * size-capped, refreshed daily and held in memory; a feed answer wins over the cache and
 * over every provider, and is never written to the cache, so a corrected feed takes
 * effect at the next refresh and a wrong cached row cannot outlive it.
 *
 * Nothing outside this file reads the database file, calls a provider or asks Dymo where
 * an address is; test/geo/one-engine.test.ts holds that.
 */

import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { continentOf, geoAllowed, lookupGeofeed, parseGeofeed, type Geofeed } from "@polaris/core";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import { Reader, type AsnResponse, type CountryResponse } from "mmdb-lib";
import { locateIp } from "@/lib/integrations/dymo";
import { takeServedLookup } from "@/lib/integrations/provider-pause";
import { getIntegrationSecret, getIntegrationState } from "@/lib/integration-service";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";

// --- the local databases ---------------------------------------------------------

/** The two files DB-IP publishes that Polaris keeps: the country of an address, and
 *  the network it belongs to (fetched only once something asks for it). */
export type LocationFile = "country" | "asn";

/** Where the copy lives, under the data folder every install already has. */
function databasePath(kind: LocationFile): string {
    return join(loadEnv().POLARIS_DATA_DIR, "geo", `dbip-${kind}-lite.mmdb`);
}

/** A month and a few days: DB-IP publishes at the start of each month. */
const REFRESH_AFTER_MS = 35 * 86_400_000;
/** After a failed fetch, how long before trying again. Visits keep flowing meanwhile. */
const RETRY_AFTER_MS = 60 * 60_000;
/** The compressed file is a few MB; anything far larger is not the file asked for. */
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120_000;

/** The file for a given month, `https://download.db-ip.com/free/dbip-country-lite-YYYY-MM.mmdb.gz`. */
export function downloadUrl(at: Date, kind: LocationFile = "country"): string {
    const month = String(at.getUTCMonth() + 1).padStart(2, "0");
    return `https://download.db-ip.com/free/dbip-${kind}-lite-${at.getUTCFullYear()}-${month}.mmdb.gz`;
}

/** The month before, for the first days of a month when the new file is not out yet. */
function previousMonth(at: Date): Date {
    return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 1));
}

async function download(kind: LocationFile, now: Date): Promise<Buffer> {
    for (const month of [now, previousMonth(now)]) {
        const response = await fetch(downloadUrl(month, kind), {
            signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
            headers: { "User-Agent": "Polaris" }
        });
        if (response.status === 404) continue;
        if (!response.ok) throw new Error(`geo database answered ${response.status}`);
        const length = Number(response.headers.get("content-length") ?? 0);
        if (length > MAX_DOWNLOAD_BYTES) throw new Error("geo database is larger than expected");
        const packed = Buffer.from(await response.arrayBuffer());
        if (packed.length > MAX_DOWNLOAD_BYTES) throw new Error("geo database is larger than expected");
        return gunzipSync(packed, { maxOutputLength: MAX_DOWNLOAD_BYTES * 4 });
    }
    throw new Error("no geo database published for this month or the last");
}

/** One of the files, held in memory and kept current. */
class LocationDatabase<Answer extends CountryResponse | AsnResponse> {
    public reader: Reader<Answer> | null = null;
    private loadedAt = 0;
    private pending: Promise<void> | null = null;
    private failedAt = 0;

    public constructor(private readonly kind: LocationFile) {}

    /** Read a copy into memory, if there is one and it opens. */
    private async loadFromDisk(): Promise<number | null> {
        try {
            const path = databasePath(this.kind);
            const [buffer, info] = await Promise.all([readFile(path), stat(path)]);
            this.reader = new Reader<Answer>(buffer);
            this.loadedAt = Date.now();
            return info.mtimeMs;
        } catch {
            return null;
        }
    }

    /**
     * Fetch a fresh copy and swap it in. Written beside the old one and renamed over it,
     * so an interrupted download never leaves a half file that the next start would read.
     */
    private async refresh(): Promise<void> {
        const raw = await download(this.kind, new Date());
        // Opening it is the check that it is a database and not an error page.
        const fresh = new Reader<Answer>(raw);
        const path = databasePath(this.kind);
        await mkdir(join(path, ".."), { recursive: true });
        const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
        try {
            await writeFile(temp, raw);
            await rename(temp, path);
        } catch (error) {
            await unlink(temp).catch(() => undefined);
            throw error;
        }
        this.reader = fresh;
        this.loadedAt = Date.now();
    }

    /**
     * Make sure a copy is loaded and current. Never throws and never runs twice at once;
     * a failure waits an hour before the next attempt.
     */
    public ensure(): Promise<void> {
        if (this.pending) return this.pending;
        const now = Date.now();
        if (this.reader && now - this.loadedAt < REFRESH_AFTER_MS) return Promise.resolve();
        if (this.failedAt && now - this.failedAt < RETRY_AFTER_MS) return Promise.resolve();
        this.pending = (async () => {
            try {
                const written = this.reader ? null : await this.loadFromDisk();
                const age =
                    written === null ? (this.reader ? now - this.loadedAt : Infinity) : now - written;
                if (age < REFRESH_AFTER_MS) {
                    // A copy from disk counts from when it was written, not from this start.
                    this.loadedAt = now - age;
                    return;
                }
                await this.refresh();
                this.failedAt = 0;
            } catch (error) {
                this.failedAt = Date.now();
                // An old copy stays in use, but counts as due so the next try comes after
                // the retry wait rather than a month from now.
                if (this.reader) this.loadedAt = this.failedAt - REFRESH_AFTER_MS;
                console.error(
                    "polaris: the analytics geo database could not be fetched:",
                    error instanceof Error ? error.message : error
                );
            } finally {
                this.pending = null;
            }
        })();
        return this.pending;
    }

    /** What the copy says about an address; null when it says nothing, or has not
     *  arrived yet (in which case fetching it starts now). */
    public get(ip: string): Answer | null {
        void this.ensure();
        try {
            return this.reader?.get(ip) ?? null;
        } catch {
            // Not an address the reader can parse.
            return null;
        }
    }

    public reset(next: Reader<Answer> | null): void {
        this.reader = next;
        this.loadedAt = next ? Date.now() : 0;
        this.pending = null;
        this.failedAt = 0;
    }
}

const countries = new LocationDatabase<CountryResponse>("country");
const networks = new LocationDatabase<AsnResponse>("asn");

/** Make sure the country file is loaded and current. Never throws. */
export function ensureGeoDatabase(): Promise<void> {
    return countries.ensure();
}

/** The ISO 3166-1 alpha-2 country of an address, or null when it is private, unknown,
 *  or the database has not arrived yet. */
export function countryOf(ip: string | null | undefined): string | null {
    if (!ip) return null;
    const code = countries.get(ip)?.country?.iso_code;
    return code && /^[A-Z]{2}$/.test(code) ? code : null;
}

/** The number of the network (AS) an address belongs to, or null when not known. */
export function asnOf(ip: string | null | undefined): number | null {
    return (ip && networks.get(ip)?.autonomous_system_number) || null;
}

/** The current copy of one of the files on disk, for handing to the edge, which has to
 *  answer without asking Polaris. Null while there is none. */
export async function locationFile(
    kind: LocationFile
): Promise<{ readonly path: string; readonly size: number; readonly mtimeMs: number } | null> {
    await (kind === "country" ? countries : networks).ensure();
    try {
        const path = databasePath(kind);
        const { size, mtimeMs } = await stat(path);
        return { path, size, mtimeMs };
    } catch {
        return null;
    }
}

/** `countryOf` for an installable app, which reaches every host service
 *  asynchronously. Never waits for the database to arrive. */
export async function countryForAddress(ip: string | null | undefined): Promise<string | null> {
    return countryOf(ip);
}

/** Whether a copy is loaded - the backfill waits for it rather than guessing. */
export function geoDatabaseReady(): boolean {
    return countries.reader !== null;
}

/** For tests: forget the loaded copy and any failure. */
export function resetGeoDatabaseForTests(next: Reader<CountryResponse> | null = null): void {
    countries.reset(next);
    networks.reset(null);
}

// --- the full answer ---------------------------------------------------------------

/** How long a cached geolocation is trusted before a lazy refresh. */
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface GeoLocation {
    countryCode: string | null;
    country: string | null;
    continent: string | null;
    /**
     * Everything below the country, which no access rule reads.
     *
     * The rules are decided per country and per continent, and always were. This
     * is for the one screen that has to describe somebody rather than judge them:
     * the report an account is handed when a session of theirs was used from
     * somewhere it should not have been. "Spain" is not something anybody can
     * take to the police; a city, whoever owns the address, and the hour it
     * happened in the local time of wherever they were standing, are.
     *
     * Null wherever the provider that answered did not say - which is some of
     * them for most addresses, and the reason none of it is ever load-bearing.
     */
    city: string | null;
    region: string | null;
    /** IANA zone, which is what turns a timestamp into a local hour. */
    timeZone: string | null;
    /** The ISP, or the hosting company when it is a rented machine - which is
     *  itself worth reading on a report. */
    network: string | null;
    /** Where on the map, when the answer says: Dymo does, the free providers do not. */
    latitude: number | null;
    longitude: number | null;
    source: string | null;
    /**
     * The country can be relied on to refuse somebody over: a published geofeed, or
     * the local country file agrees with the answer, so two independent sources. A lone
     * provider's answer is an opinion (`geoRefusalOutcome` in @polaris/core). Never stored.
     */
    corroborated?: boolean;
}

const UNKNOWN: GeoLocation = {
    countryCode: null,
    country: null,
    continent: null,
    city: null,
    region: null,
    timeZone: null,
    network: null,
    latitude: null,
    longitude: null,
    source: null
};

/** What a provider hands back before the continent is worked out and the row is
 *  written. Everything but the country is optional, because most of it is. */
interface ProviderAnswer {
    countryCode: string;
    country: string;
    city?: string;
    region?: string;
    timeZone?: string;
    network?: string;
}

/** A field from a provider, kept only when it says something. Bounded, because it
 *  is a string from a third party that ends up on a screen. */
function said(value: unknown): string | null {
    const text = typeof value === "string" ? value.trim() : "";
    return text ? text.slice(0, 120) : null;
}

/** Whether an address is private/reserved (LAN, loopback) - never geolocated. */
function isPrivateAddress(ip: string): boolean {
    const value = ip.trim().toLowerCase();
    if (value === "" || value === "::1" || value === "localhost") return true;
    if (value.startsWith("127.") || value.startsWith("10.") || value.startsWith("192.168.")) return true;
    if (value.startsWith("169.254.") || value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd")) {
        return true;
    }
    const m = /^172\.(\d+)\./.exec(value);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    return false;
}

function fetchWithTimeout(url: string, ms = 3500): Promise<Response> {
    return fetch(url, { signal: AbortSignal.timeout(ms), headers: { "User-Agent": "Polaris" } });
}

type Provider = (ip: string) => Promise<ProviderAnswer | null>;

const PROVIDERS: Array<{ name: string; run: Provider }> = [
    {
        name: "ip-api",
        run: async (ip) => {
            const res = await fetchWithTimeout(
                `http://ip-api.com/json/${ip}?fields=status,country,countryCode,city,regionName,timezone,isp,org`
            );
            if (!res.ok) return null;
            const d = (await res.json()) as {
                status?: string;
                country?: string;
                countryCode?: string;
                city?: string;
                regionName?: string;
                timezone?: string;
                isp?: string;
                org?: string;
            };
            if (d.status !== "success" || !d.countryCode) return null;
            return {
                countryCode: d.countryCode,
                country: d.country ?? "",
                ...detail(d.city, d.regionName, d.timezone, d.isp || d.org)
            };
        }
    },
    {
        name: "ipwho.is",
        run: async (ip) => {
            const res = await fetchWithTimeout(
                `https://ipwho.is/${ip}?fields=success,country,country_code,city,region,timezone,connection`
            );
            if (!res.ok) return null;
            const d = (await res.json()) as {
                success?: boolean;
                country?: string;
                country_code?: string;
                city?: string;
                region?: string;
                timezone?: { id?: string };
                connection?: { isp?: string; org?: string };
            };
            if (!d.success || !d.country_code) return null;
            return {
                countryCode: d.country_code,
                country: d.country ?? "",
                ...detail(d.city, d.region, d.timezone?.id, d.connection?.isp || d.connection?.org)
            };
        }
    },
    {
        name: "freeipapi",
        run: async (ip) => {
            const res = await fetchWithTimeout(`https://freeipapi.com/api/json/${ip}`);
            if (!res.ok) return null;
            const d = (await res.json()) as {
                countryCode?: string;
                countryName?: string;
                cityName?: string;
                regionName?: string;
                timeZone?: string;
            };
            if (!d.countryCode) return null;
            return {
                countryCode: d.countryCode,
                country: d.countryName ?? "",
                ...detail(d.cityName, d.regionName, d.timeZone, undefined)
            };
        }
    },
    {
        name: "ipapi.co",
        run: async (ip) => {
            const res = await fetchWithTimeout(`https://ipapi.co/${ip}/json/`);
            if (!res.ok) return null;
            const d = (await res.json()) as {
                country_code?: string;
                country_name?: string;
                city?: string;
                region?: string;
                timezone?: string;
                org?: string;
                error?: boolean;
            };
            if (d.error || !d.country_code) return null;
            return {
                countryCode: d.country_code,
                country: d.country_name ?? "",
                ...detail(d.city, d.region, d.timezone, d.org)
            };
        }
    }
];

/** The optional half of an answer, in the one shape the providers are read into.
 *  Each of them names these four things differently and some omit several. */
function detail(
    city: unknown,
    region: unknown,
    timeZone: unknown,
    network: unknown
): Pick<ProviderAnswer, "city" | "region" | "timeZone" | "network"> {
    const answer: Pick<ProviderAnswer, "city" | "region" | "timeZone" | "network"> = {};
    const town = said(city);
    const area = said(region);
    const zone = said(timeZone);
    const owner = said(network);
    if (town) answer.city = town;
    if (area) answer.region = area;
    if (zone) answer.timeZone = zone;
    if (owner) answer.network = owner;
    return answer;
}

/** Query providers in order; the first with a country code wins. */
async function lookupFromProviders(ip: string): Promise<GeoLocation> {
    for (const provider of PROVIDERS) {
        try {
            const result = await provider.run(ip);
            if (result?.countryCode) {
                const countryCode = result.countryCode.toUpperCase();
                return {
                    countryCode,
                    country: result.country || null,
                    continent: continentOf(countryCode),
                    city: result.city ?? null,
                    region: result.region ?? null,
                    timeZone: result.timeZone ?? null,
                    network: result.network ?? null,
                    latitude: null,
                    longitude: null,
                    source: provider.name
                };
            }
        } catch {
            // Provider unreachable or malformed; try the next one.
        }
    }
    return UNKNOWN;
}

/**
 * Where an address is, from Dymo, when the operator gave it a key. Null with no
 * integration, no key, no lookup left in the budget, or any failure - the caller
 * then falls back to the free providers.
 */
async function lookupFromDymo(ip: string): Promise<GeoLocation | null> {
    const state = await getIntegrationState("dymo");
    if (!state?.enabled) return null;
    const apiKey = await getIntegrationSecret("dymo");
    if (!apiKey || !(await takeServedLookup("dymo"))) return null;
    try {
        const place = await locateIp(apiKey, ip);
        if (!place) return null;
        return {
            ...UNKNOWN,
            countryCode: place.countryCode,
            continent: continentOf(place.countryCode),
            city: place.city,
            latitude: place.latitude,
            longitude: place.longitude,
            source: "dymo"
        };
    } catch {
        return null;
    }
}

// --- published geofeeds ------------------------------------------------------------

/**
 * Networks known to publish an RFC 8805 geofeed, checked live on 2026-12-20:
 * - Starlink: https://geoip.starlinkisp.net/feed.csv (~550 kB, 200 OK). The incident
 *   behind this (BUG-0432) was 150.228.85.0/24 published as ES, Madrid while Dymo said US.
 * Discovery for a network not listed here is RFC 9632: the `geofeed:` attribute of the RIR
 * inetnum/inet6num object, or a `Geofeed <url>` remark in ARIN's RDAP. That needs a
 * whois/RDAP query per unknown prefix and is not built here. Also published but left out
 * on purpose: Cloudflare (https://api.cloudflare.com/local-ip-ranges.csv, ~6 MB) and iCloud
 * Private Relay (https://mask-api.icloud.com/egress-ip-ranges.csv, ~12 MB). Both describe
 * relay egress rather than an ISP's customers and cost far more memory.
 */
export const GEOFEEDS: ReadonlyArray<{ name: string; url: string; network: string; }> = [
    { name: "starlink", url: "https://geoip.starlinkisp.net/feed.csv", network: "Starlink" }
];

/** A feed is a few hundred kB; far larger is not the file asked for. */
const GEOFEED_MAX_BYTES = 8 * 1024 * 1024;
const GEOFEED_TIMEOUT_MS = 20_000;
const GEOFEED_REFRESH_MS = 24 * 60 * 60 * 1000;
const GEOFEED_RETRY_MS = 60 * 60 * 1000;

interface FeedState {
    feed: Geofeed | null;
    loadedAt: number;
    failedAt: number;
    pending: Promise<void> | null;
}

const feedStates = new Map<string, FeedState>();

async function fetchGeofeed(url: string): Promise<Geofeed> {
    const response = await configuredRequest(
        url,
        { headers: { "User-Agent": "Polaris", Accept: "text/csv,text/plain" }, timeoutMs: GEOFEED_TIMEOUT_MS },
        { allowPrivate: false }
    );
    if (!response.ok) throw new Error(`geofeed answered ${response.status}`);
    // undici's Response is the platform's in every way read here; the cast only reconciles the declarations.
    const bytes = await readCapped(response as unknown as Parameters<typeof readCapped>[0], GEOFEED_MAX_BYTES);
    if (!bytes) throw new Error("geofeed is larger than expected");
    const feed = parseGeofeed(Buffer.from(bytes).toString("utf8"));
    // An error page parses to nothing; keep the copy already held rather than swap it for empty.
    if (feed.size === 0) throw new Error("geofeed holds no prefixes");
    return feed;
}

/** Make sure every listed feed is loaded and under a day old. Never throws and never runs
 *  one feed's fetch twice at once; a failure keeps the old copy and waits an hour. */
export async function ensureGeofeeds(
    feeds: ReadonlyArray<{ name: string; url: string; }> = GEOFEEDS,
    fetcher: (url: string) => Promise<Geofeed> = fetchGeofeed
): Promise<void> {
    await Promise.all(
        feeds.map((entry) => {
            let held = feedStates.get(entry.name);
            if (!held) {
                held = { feed: null, loadedAt: 0, failedAt: 0, pending: null };
                feedStates.set(entry.name, held);
            }
            if (held.pending) return held.pending;
            const now = Date.now();
            if (held.feed && now - held.loadedAt < GEOFEED_REFRESH_MS) return undefined;
            if (held.failedAt && now - held.failedAt < GEOFEED_RETRY_MS) return undefined;
            const state = held;
            state.pending = (async () => {
                try {
                    state.feed = await fetcher(entry.url);
                    state.loadedAt = Date.now();
                    state.failedAt = 0;
                } catch (error) {
                    state.failedAt = Date.now();
                    console.error(
                        `polaris: geofeed ${entry.name} could not be fetched:`,
                        error instanceof Error ? error.message : error
                    );
                } finally {
                    state.pending = null;
                }
            })();
            return state.pending;
        })
    );
}

/** The published place of an address from the feeds loaded now, or null. */
export function geofeedLocation(ip: string): GeoLocation | null {
    for (const entry of GEOFEEDS) {
        const feed = feedStates.get(entry.name)?.feed;
        const hit = feed ? lookupGeofeed(feed, ip) : null;
        if (!hit) continue;
        return {
            ...UNKNOWN,
            countryCode: hit.countryCode,
            continent: continentOf(hit.countryCode),
            region: hit.region,
            city: hit.city,
            network: entry.network,
            source: "geofeed"
        };
    }
    return null;
}

/** For tests: forget every loaded feed, or install some. */
export function resetGeofeedsForTests(installed?: Record<string, Geofeed>): void {
    feedStates.clear();
    for (const [name, feed] of Object.entries(installed ?? {})) {
        feedStates.set(name, { feed, loadedAt: Date.now(), failedAt: 0, pending: null });
    }
}

/** Lookups in progress, so a burst for one address is one lookup. */
const inFlight = new Map<string, Promise<GeoLocation>>();

/**
 * Resolve an IP to a location: the database cache, then Dymo, then the free
 * providers - and the local file's country when neither names one. A positive answer
 * is cached; a failure is not, so it is retried rather than remembered.
 */
export function locate(ip: string): Promise<GeoLocation> {
    if (isPrivateAddress(ip)) return Promise.resolve(UNKNOWN);
    const running = inFlight.get(ip);
    if (running) return running;
    const lookup = resolveUncached(ip)
        .then((found) => ({ ...found, corroborated: isCorroborated(ip, found) }))
        .finally(() => inFlight.delete(ip));
    inFlight.set(ip, lookup);
    return lookup;
}

function isCorroborated(ip: string, found: GeoLocation): boolean {
    if (!found.countryCode) return false;
    if (found.source === "geofeed") return true;
    return found.source !== "local" && countryOf(ip) === found.countryCode;
}

async function resolveUncached(ip: string): Promise<GeoLocation> {
    // The network's own word first, over a cached row and over every provider.
    await ensureGeofeeds();
    const published = geofeedLocation(ip);
    if (published) return published;

    const cached = await prisma.geoIpCache.findUnique({ where: { ip } }).catch(() => null);
    if (cached && Date.now() - cached.updatedAt.getTime() < CACHE_TTL_MS) {
        return {
            countryCode: cached.countryCode,
            country: cached.country,
            continent: cached.continent,
            city: cached.city,
            region: cached.region,
            timeZone: cached.timeZone,
            network: cached.network,
            latitude: cached.latitude,
            longitude: cached.longitude,
            source: cached.source
        };
    }

    const resolved = (await lookupFromDymo(ip)) ?? (await lookupFromProviders(ip));
    // The local file names a country when nobody else did, so a visitor behind
    // unreachable providers still has one.
    if (!resolved.countryCode) {
        const local = countryOf(ip);
        if (local) return { ...UNKNOWN, countryCode: local, continent: continentOf(local), source: "local" };
        return resolved;
    }
    await prisma.geoIpCache
        .upsert({ where: { ip }, create: { ip, ...resolved }, update: resolved })
        .catch(() => undefined);
    return resolved;
}

/**
 * Whether an IP passes a country/continent allowlist. Empty lists skip the lookup
 * entirely (no restriction). An unknown location is admitted (see module note).
 */
export async function geoAllowedForIp(
    ip: string | undefined,
    allowedCountries: readonly string[],
    allowedContinents: readonly string[]
): Promise<boolean> {
    if (allowedCountries.length === 0 && allowedContinents.length === 0) return true;
    if (!ip) return true;
    const { countryCode } = await locate(ip);
    return geoAllowed(countryCode, allowedCountries, allowedContinents);
}
