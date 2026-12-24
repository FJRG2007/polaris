/**
 * Geofeeds: the files an ISP publishes to say where its own address ranges are
 * (RFC 8805, "A Format for Self-Published IP Geolocation Feeds"). The operator of
 * a network knows where its customers are better than any third-party database,
 * which matters most for carrier-grade NAT and satellite ISPs, whose addresses
 * the databases routinely place at the ground station or in another country.
 *
 * Pure: parsing a feed and finding the most specific prefix covering an address.
 * Fetching, caching and refreshing live in the one location engine
 * (`apps/web/src/lib/ip-location.ts`).
 *
 * Line format: `prefix,country,region,city,postal` with `#` comments; only the
 * prefix and the ISO 3166-1 country are required here. A line that does not parse
 * is skipped, because one malformed line must not discard the rest of a feed.
 */

import ipaddr from "ipaddr.js";

export interface GeofeedPlace {
    /** ISO 3166-1 alpha-2, upper case. */
    readonly countryCode: string;
    /** ISO 3166-2 subdivision as published (`ES-MD`), or null. */
    readonly region: string | null;
    readonly city: string | null;
}

/** Prefixes grouped by family and length, each keyed by its masked address, so a
 *  lookup is one probe per distinct prefix length and never a scan of the feed. */
export interface Geofeed {
    readonly lengths4: readonly number[];
    readonly lengths6: readonly number[];
    readonly entries: ReadonlyMap<string, GeofeedPlace>;
    readonly size: number;
}

/** Longest prefix a feed line may carry; no feed legitimately lists host routes
 *  more specific than this, and bounding it bounds a hostile file's cost. */
const MAX_V4 = 32;
const MAX_V6 = 128;

function keyOf(bytes: readonly number[], length: number): string {
    const out: string[] = [];
    let remaining = length;
    for (const byte of bytes) {
        if (remaining <= 0) break;
        const bits = Math.min(8, remaining);
        const mask = (0xff << (8 - bits)) & 0xff;
        out.push((byte & mask).toString(16).padStart(2, "0"));
        remaining -= bits;
    }
    return `${bytes.length}/${length}/${out.join("")}`;
}

function field(value: string | undefined): string | null {
    const text = (value ?? "").trim();
    return text ? text.slice(0, 120) : null;
}

/** Read a feed. Unknown or malformed lines are skipped; the result may be empty. */
export function parseGeofeed(text: string): Geofeed {
    const entries = new Map<string, GeofeedPlace>();
    const lengths4 = new Set<number>();
    const lengths6 = new Set<number>();
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const [prefix, country, region, city] = line.split(",");
        const countryCode = (country ?? "").trim().toUpperCase();
        if (!prefix || !/^[A-Z]{2}$/.test(countryCode)) continue;
        const slash = prefix.indexOf("/");
        try {
            const address = ipaddr.parse(slash < 0 ? prefix.trim() : prefix.slice(0, slash).trim());
            const max = address.kind() === "ipv4" ? MAX_V4 : MAX_V6;
            const length = slash < 0 ? max : Number(prefix.slice(slash + 1));
            if (!Number.isInteger(length) || length < 0 || length > max) continue;
            const bytes = address.toByteArray();
            // The first published line for a prefix wins; a duplicate is the feed contradicting itself.
            const key = keyOf(bytes, length);
            if (entries.has(key)) continue;
            entries.set(key, { countryCode, region: field(region), city: field(city) });
            (address.kind() === "ipv4" ? lengths4 : lengths6).add(length);
        } catch {
            continue;
        }
    }
    const desc = (set: Set<number>): number[] => [...set].sort((a, b) => b - a);
    return { lengths4: desc(lengths4), lengths6: desc(lengths6), entries, size: entries.size };
}

/** The place of the most specific prefix covering `ip`, or null. */
export function lookupGeofeed(feed: Geofeed, ip: string): GeofeedPlace | null {
    if (feed.size === 0) return null;
    let address: ipaddr.IPv4 | ipaddr.IPv6;
    try {
        const parsed = ipaddr.parse(ip.trim());
        address = parsed.kind() === "ipv6" && (parsed as ipaddr.IPv6).isIPv4MappedAddress()
            ? (parsed as ipaddr.IPv6).toIPv4Address()
            : parsed;
    } catch {
        return null;
    }
    const bytes = address.toByteArray();
    for (const length of address.kind() === "ipv4" ? feed.lengths4 : feed.lengths6) {
        const hit = feed.entries.get(keyOf(bytes, length));
        if (hit) return hit;
    }
    return null;
}
