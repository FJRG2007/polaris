/**
 * The address intelligence the edge enforces: automatic bans, Tor exit nodes, and
 * addresses a reputation provider flagged.
 *
 * All three are the same shape of problem and none of them fits in the per-request
 * header the rest of the firewall travels in. The Tor exit list alone is a few
 * thousand addresses; stamping that onto every request would cost more than the
 * check it enables. So they travel out of band instead: Polaris writes a snapshot
 * file into the directory the edge already shares, and the guard holds it in memory.
 *
 * What that buys, in order of importance:
 *
 *   - The hot path never does I/O and never makes a network call. A verdict is a Set
 *     lookup, and a reputation provider being slow or down cannot slow down or break
 *     a single request.
 *   - The last snapshot stays on disk, so the edge keeps enforcing every ban and
 *     every flagged address while the control plane is down - the same property the
 *     header-carried rules have.
 *   - A ban expires by timestamp rather than by anyone remembering to lift it, so a
 *     guard that never gets another snapshot forgets its bans instead of turning a
 *     transient block into a permanent one.
 *
 * This module is pure and holds the format plus the matcher; reading and writing the
 * file belongs to the two sides.
 */

import { ipAllowed } from "./cidr.js";
import { compileIpSet, type IpSet } from "./ip-set.js";
import { compileEndpoints, wafEndpointSchema } from "./waf-endpoints.js";
import type { EndpointIndex, EndpointMatch, WafEndpoint } from "./waf-endpoints.js";
import { WAF_INTEL_CAUSES, type WafIntelCause } from "./waf-block-cause.js";

/** The location databases, written beside the snapshot for the guard to open. */
export const GEO_COUNTRY_FILE = "geo-country.mmdb";
export const GEO_ASN_FILE = "geo-asn.mmdb";

/** Bumped when the shape changes incompatibly. A guard that does not recognize the
 *  version ignores the file rather than guessing at it. */
export const WAF_INTEL_VERSION = 1;

/** Why an address is in the snapshot, so a block can say so and the analytics can
 *  separate "we banned this one" from "a provider told us about it". */
export const WAF_INTEL_REASONS = ["ban", "tor", "reputation", "manual"] as const;
export type WafIntelReason = (typeof WAF_INTEL_REASONS)[number];

export interface WafIntelEntry {
    readonly reason: WafIntelReason;
    /** Epoch ms the entry stops applying, or null for "until it is withdrawn". */
    readonly until: number | null;
    /** Short human-readable cause ("404 flood", "CriminalIP: scanner"). */
    readonly note?: string;
    /**
     * Answer with the browser check rather than a refusal. For what the evidence
     * cannot tell from a person - a 404 burst, a rate-limit flood, or any automatic
     * verdict on an address an account in good standing uses - so a browser passes
     * on its own and a script does not. A guard that predates this drops the field
     * and blocks, which is what every guard did before.
     */
    readonly challenge?: boolean;
    /**
     * What the block page may tell the visitor about this entry - a Tor exit, a VPN,
     * a datacenter, a rate limit - decided by Polaris when it writes the snapshot
     * (`wafIntelCause`). Absent is the generic sentence, and a guard that predates
     * this drops it and says the generic sentence too.
     */
    readonly cause?: WafIntelCause;
}

export interface WafIntelSnapshot {
    readonly v: number;
    /** Epoch ms this snapshot was produced, so a stale one is recognizable. */
    readonly at: number;
    /** Single addresses, which is what almost everything here is - a ban, a Tor exit,
     *  a flagged host. Keyed for O(1) lookup at any size. */
    readonly ips: Readonly<Record<string, WafIntelEntry>>;
    /** Ranges, kept separate because they cost a linear scan and are rare. */
    readonly cidrs: readonly (readonly [string, WafIntelEntry])[];
    /**
     * When each user's groups and roles last moved, in epoch ms, for the users whose
     * membership changed recently enough for a live token to still be claiming the
     * old one.
     *
     * An edge token states the principals its holder resolved to when it was minted,
     * and the guard trusts that statement for hours so it can decide offline. Without
     * this, moving somebody out of a group would not reach a running service until
     * their token expired. With it, the guard can see that a token predates the
     * change and send its holder back for one that does not.
     *
     * Only the changes matter, never the memberships themselves - this file is
     * readable by every guard, and the answer to "who is in what" is not the edge's
     * business. Pruned to the token lifetime, so it stays a handful of entries.
     */
    readonly moved: Readonly<Record<string, number>>;
    /** The saved address lists rules point at, by id. A guard that predates them drops
     *  the field, and the rules that name them with it. */
    readonly lists?: Readonly<Record<string, readonly string[]>>;
    /** The client certificates in force: SHA-256 of each to the scope that issued it. */
    readonly certs?: Readonly<Record<string, string>>;
    /** The addresses each scope lists for its service. */
    readonly endpoints?: Readonly<Record<string, readonly WafEndpoint[]>>;
}

export const EMPTY_WAF_INTEL: WafIntelSnapshot = {
    v: WAF_INTEL_VERSION,
    at: 0,
    ips: {},
    cidrs: [],
    moved: {}
};

/**
 * The snapshot as the guard queries it. Built once per file read, then asked once
 * per request: the whole point is that `match` does no parsing, no allocation in the
 * common case, and no I/O.
 */
export interface WafIntelIndex {
    readonly at: number;
    readonly size: number;
    /** The entry blocking this address right now, or null. A reputation entry only
     *  when nothing stricter - a ban, Tor, a manual range - covers the address too. */
    match(ip: string | null | undefined, now: number): WafIntelEntry | null;
    /** Epoch ms this user's groups or roles last moved, or null if nothing recent
     *  is known - which is the answer for almost everybody, almost always. */
    movedAt(userId: string): number | null;
    /** Whether an address is on a saved list; null when there is no such list. */
    onList(id: string, ip: string | null | undefined): boolean | null;
    /** The scope that issued a certificate still in force, by its SHA-256. */
    certScope(fingerprint: string): string | null;
    /** What a scope's list says about an address; null when there is no such list. */
    endpoint(
        scope: string,
        method: string | null | undefined,
        path: string | null | undefined
    ): EndpointMatch | null;
}

/** True while the entry still applies. A null expiry never lapses; it is withdrawn
 *  by the next snapshot not containing it. */
function live(entry: WafIntelEntry, now: number): boolean {
    return entry.until === null || entry.until > now;
}

/** Index a snapshot for lookup. Tolerates a foreign or malformed value by indexing
 *  nothing: an unreadable snapshot must not block traffic, because it would block
 *  all of it. */
export function indexWafIntel(snapshot: unknown): WafIntelIndex {
    const parsed = asSnapshot(snapshot);
    const ips = new Map<string, WafIntelEntry>(Object.entries(parsed.ips));
    const cidrs = parsed.cidrs;
    const moved = new Map<string, number>(Object.entries(parsed.moved));
    const lists = new Map<string, IpSet>(
        Object.entries(parsed.lists ?? {}).map(([id, entries]) => [id, compileIpSet(entries)])
    );
    const certs = new Map<string, string>(Object.entries(parsed.certs ?? {}));
    const endpoints = new Map<string, EndpointIndex>(
        Object.entries(parsed.endpoints ?? {}).map(([scope, list]) => [scope, compileEndpoints(list)])
    );
    return {
        at: parsed.at,
        size: ips.size + cidrs.length,
        match(ip, now) {
            if (!ip) return null;
            const exact = ips.get(ip);
            const found = exact && live(exact, now) ? exact : null;
            if (found && found.reason !== "reputation") return found;
            let weakest: WafIntelEntry | null = found;
            for (const [range, entry] of cidrs) {
                if (!live(entry, now) || !ipAllowed(ip, [range])) continue;
                if (entry.reason !== "reputation") return entry;
                weakest ??= entry;
            }
            return weakest;
        },
        movedAt(userId) {
            return moved.get(userId) ?? null;
        },
        onList(id, ip) {
            const list = lists.get(id);
            return list && ip ? list.has(ip) : null;
        },
        certScope(fingerprint) {
            return certs.get(fingerprint) ?? null;
        },
        endpoint(scope, method, path) {
            return endpoints.get(scope)?.match(method, path) ?? null;
        }
    };
}

/** Validate the decoded file without a schema dependency - this runs in the guard,
 *  which is deliberately tiny, and it must never throw on hostile input. */
function asSnapshot(value: unknown): WafIntelSnapshot {
    if (!value || typeof value !== "object") return EMPTY_WAF_INTEL;
    const raw = value as Partial<WafIntelSnapshot>;
    if (raw.v !== WAF_INTEL_VERSION) return EMPTY_WAF_INTEL;
    const ips: Record<string, WafIntelEntry> = {};
    if (raw.ips && typeof raw.ips === "object") {
        for (const [ip, entry] of Object.entries(raw.ips)) {
            const parsed = asEntry(entry);
            if (parsed) ips[ip] = parsed;
        }
    }
    const cidrs: [string, WafIntelEntry][] = [];
    if (Array.isArray(raw.cidrs)) {
        for (const pair of raw.cidrs) {
            if (!Array.isArray(pair) || typeof pair[0] !== "string") continue;
            const parsed = asEntry(pair[1]);
            if (parsed) cidrs.push([pair[0], parsed]);
        }
    }
    const moved: Record<string, number> = {};
    if (raw.moved && typeof raw.moved === "object") {
        for (const [userId, at] of Object.entries(raw.moved)) {
            if (typeof at === "number" && Number.isFinite(at)) moved[userId] = at;
        }
    }
    const lists: Record<string, string[]> = {};
    if (raw.lists && typeof raw.lists === "object") {
        for (const [id, entries] of Object.entries(raw.lists)) {
            if (!Array.isArray(entries)) continue;
            lists[id] = entries.filter((entry): entry is string => typeof entry === "string");
        }
    }
    const certs: Record<string, string> = {};
    if (raw.certs && typeof raw.certs === "object") {
        for (const [fingerprint, scope] of Object.entries(raw.certs)) {
            if (typeof scope === "string") certs[fingerprint] = scope;
        }
    }
    const endpoints: Record<string, WafEndpoint[]> = {};
    if (raw.endpoints && typeof raw.endpoints === "object") {
        for (const [scope, list] of Object.entries(raw.endpoints)) {
            if (!Array.isArray(list)) continue;
            endpoints[scope] = list.flatMap((entry) => {
                const one = wafEndpointSchema.safeParse(entry);
                return one.success ? [one.data] : [];
            });
        }
    }
    return {
        v: WAF_INTEL_VERSION,
        at: typeof raw.at === "number" ? raw.at : 0,
        ips,
        cidrs,
        moved,
        lists,
        certs,
        endpoints
    };
}

function asEntry(value: unknown): WafIntelEntry | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<WafIntelEntry>;
    if (!WAF_INTEL_REASONS.includes(raw.reason as WafIntelReason)) return null;
    const until = raw.until;
    if (until !== null && typeof until !== "number") return null;
    return {
        reason: raw.reason as WafIntelReason,
        until,
        ...(typeof raw.note === "string" ? { note: raw.note } : {}),
        ...(raw.challenge === true ? { challenge: true } : {}),
        ...((WAF_INTEL_CAUSES as readonly unknown[]).includes(raw.cause) ? { cause: raw.cause } : {})
    };
}

/**
 * The paths a person needs to sign in, sign up or accept an invite on the dashboard,
 * which a REPUTATION verdict alone never closes.
 *
 * A reputation provider describes an address, and a shared one - a VPN, WARP, iCloud
 * Private Relay, a carrier's NAT - is described by what other people did from it. A
 * ban on that evidence used to take the whole dashboard away, the sign-in page with it,
 * from somebody who had never been seen before. A jail ban that lifts on its own is
 * treated the same way (`signInLiftsBan`): the person on the address may not be the
 * one who tripped it. A permanent ban, a Tor exit and a manual entry keep blocking
 * everything: those are a credential hunt or the operator's own decision. Once the
 * person signs in, Polaris lifts the ban itself, so the rest of the dashboard follows.
 *
 * Prefixes, matched against the path alone. `/api/auth/` is the sign-in API,
 * `/oauth/` the sign-in, invite, enrollment and recovery pages (server actions post to
 * the page's own path), `/edge/` the sign-in handoff for protected services.
 */
const SIGN_IN_PREFIXES = [
    "/oauth/",
    "/api/auth/",
    "/edge/",
    "/_next/static/",
    "/backgrounds/",
    "/logos/"
] as const;
const SIGN_IN_EXACT = new Set([
    "/oauth",
    "/api/version",
    "/favicon.ico",
    "/icon.svg",
    "/apple-touch-icon.png",
    "/manifest.webmanifest",
    "/polaris-mark-128.png",
    "/polaris-mark-192.png",
    "/polaris-mark-512.png",
    "/sw.js",
    "/offline.html",
    "/robots.txt"
]);

/**
 * Whether a ban that lifts on its own leaves the way to sign in open. It is about
 * what the address did, but a person on it - behind the same router as whoever did
 * it, or whose own tab misbehaved - has to be able to show they have an account,
 * and signing in lifts it (`liftBanOnSignIn`). A ban that stands until an operator
 * lifts it (a credential probe) does not, nor does a Tor exit or a manual entry.
 */
export function signInLiftsBan(entry: WafIntelEntry): boolean {
    return entry.reason === "reputation" || (entry.reason === "ban" && entry.until !== null);
}

/** Whether an entry is to be stepped over for this request path: one that signing
 *  in lifts, only these paths, and never a path that walks out of them with `..`. */
export function reputationSparesPath(
    entry: WafIntelEntry,
    path: string | null | undefined
): boolean {
    if (!signInLiftsBan(entry) || !path) return false;
    if (path.includes("..") || path.includes("%2e") || path.includes("%2E")) return false;
    return SIGN_IN_EXACT.has(path) || SIGN_IN_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/** Assemble a snapshot, dropping anything that has already expired so the file does
 *  not grow without bound. */
export function buildWafIntel(
    entries: Iterable<readonly [string, WafIntelEntry]>,
    now: number,
    moved: Iterable<readonly [string, number]> = [],
    lists: Iterable<readonly [string, readonly string[]]> = [],
    certs: Iterable<readonly [string, string]> = [],
    endpoints: Iterable<readonly [string, readonly WafEndpoint[]]> = []
): WafIntelSnapshot {
    const ips: Record<string, WafIntelEntry> = {};
    const cidrs: [string, WafIntelEntry][] = [];
    for (const [address, entry] of entries) {
        if (!live(entry, now)) continue;
        if (address.includes("/")) cidrs.push([address, entry]);
        else if (entry.reason !== "reputation" || !ips[address]) ips[address] = entry;
    }
    return {
        v: WAF_INTEL_VERSION,
        at: now,
        ips,
        cidrs,
        moved: Object.fromEntries(moved),
        lists: Object.fromEntries(lists),
        certs: Object.fromEntries(certs),
        endpoints: Object.fromEntries(endpoints)
    };
}
