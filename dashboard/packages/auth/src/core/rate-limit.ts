/**
 * How often one address may call one auth path, with the limits every
 * installed Polaris already applies:
 *
 * - On in production only, in memory, per process.
 * - Counted per client address and normalized path (the `/api/auth` prefix
 *   and trailing slashes removed), before the request is routed - an unknown
 *   path is counted too.
 * - 100 requests per 10 s by default. `/sign-in*`, `/sign-up*`,
 *   `/change-password*` and `/change-email*` 3 per 10 s;
 *   `/request-password-reset` and `/send-verification-email` (and the paths
 *   that share their rule) 3 per 60 s. A plugin rule, the first that matches in
 *   plugin order, replaces either.
 * - A refused request answers 429 with `X-Retry-After` in whole seconds.
 *
 * The client address is the single value of `X-Forwarded-For`; a list, or
 * anything that is not an address, is no address. IPv6 is grouped by its /64
 * and an IPv4-mapped IPv6 address counts as the IPv4 one. With no address,
 * production shares one bucket per path; development and test count it as
 * the loopback address.
 */

import { isIPv4, isIPv6 } from "node:net";

export interface RateLimitRule {
    /** Seconds. */
    readonly window: number;
    readonly max: number;
}

export interface PathRule extends RateLimitRule {
    readonly matches: (path: string) => boolean;
}

export const DEFAULT_RULE: RateLimitRule = { window: 10, max: 100 };

export const SPECIAL_RULES: readonly PathRule[] = [
    {
        matches: (path) =>
            path.startsWith("/sign-in") ||
            path.startsWith("/sign-up") ||
            path.startsWith("/change-password") ||
            path.startsWith("/change-email"),
        window: 10,
        max: 3
    },
    {
        matches: (path) =>
            path === "/request-password-reset" ||
            path === "/send-verification-email" ||
            path.startsWith("/forget-password") ||
            path === "/email-otp/send-verification-otp" ||
            path === "/email-otp/request-password-reset",
        window: 60,
        max: 3
    }
];

/** The rules Polaris's plugins add, in plugin order. */
export const SECOND_FACTOR_RULE: PathRule = {
    matches: (path) => path.startsWith("/two-factor/"),
    window: 10,
    max: 3
};

export function qrSignInRule(expiresInSeconds: number): PathRule {
    return { matches: (path) => path === "/device", window: expiresInSeconds, max: 5 };
}

export const EMAILED_LINK_RULE: PathRule = {
    matches: (path) =>
        path.startsWith("/sign-in/magic-link") || path.startsWith("/magic-link/verify"),
    window: 60,
    max: 5
};

const NODE_ENV = process.env.NODE_ENV ?? "development";

/** Whether the limiter runs: production only, unless configured otherwise. */
export const RATE_LIMIT_ON_BY_DEFAULT = NODE_ENV === "production";

function inDevelopmentOrTest(): boolean {
    return (
        NODE_ENV === "dev" ||
        NODE_ENV === "development" ||
        NODE_ENV === "test" ||
        (process.env.TEST ? process.env.TEST !== "false" : false)
    );
}

function plainIPv6(text: string): boolean {
    return isIPv6(text) && !text.includes("%");
}

function expandIPv6(input: string): string[] {
    let address = input;
    const tailStart = address.lastIndexOf(":") + 1;
    const tail = address.slice(tailStart);
    if (isIPv4(tail)) {
        const [a = 0, b = 0, c = 0, d = 0] = tail.split(".").map(Number);
        address = `${address.slice(0, tailStart)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    if (address.includes("::")) {
        const [leftText, rightText] = address.split("::");
        const left = leftText ? leftText.split(":") : [];
        const right = rightText ? rightText.split(":") : [];
        return [
            ...left.map((group) => group.padStart(4, "0")),
            ...Array<string>(8 - left.length - right.length).fill("0000"),
            ...right.map((group) => group.padStart(4, "0"))
        ];
    }
    return address.split(":").map((group) => group.padStart(4, "0"));
}

function mappedIPv4(address: string): string | null {
    const lower = address.toLowerCase();
    if (lower.startsWith("::ffff:")) {
        const rest = lower.slice(7);
        if (isIPv4(rest)) return rest;
    }
    const parts = address.split(":");
    if (parts.length === 7 && parts[5]?.toLowerCase() === "ffff") {
        const rest = parts[6];
        if (rest && isIPv4(rest)) return rest;
    }
    if (lower.includes("::ffff:") || lower.includes(":ffff:")) {
        const groups = expandIPv6(address);
        if (
            groups.length === 8 &&
            groups.slice(0, 5).every((group) => group === "0000") &&
            groups[5] === "ffff" &&
            groups[6] &&
            groups[7]
        ) {
            const byte = (group: string, at: number) =>
                Number.parseInt(group.substring(at, at + 2), 16);
            return `${byte(groups[6], 0)}.${byte(groups[6], 2)}.${byte(groups[7], 0)}.${byte(groups[7], 2)}`;
        }
    }
    return null;
}

/** The address a limit is counted under: IPv4 as is, IPv6 by its /64, lower case. */
export function normalizeAddress(address: string, ipv6Subnet = 64): string {
    if (isIPv4(address) || !plainIPv6(address)) return address.toLowerCase();
    const mapped = mappedIPv4(address);
    if (mapped) return mapped.toLowerCase();
    const groups = expandIPv6(address);
    if (ipv6Subnet >= 128) return groups.join(":").toLowerCase();
    let bits = Math.max(0, Math.floor(ipv6Subnet));
    return groups
        .map((group) => {
            if (bits <= 0) return "0000";
            if (bits >= 16) {
                bits -= 16;
                return group;
            }
            const masked = Number.parseInt(group, 16) & ((0xffff << (16 - bits)) & 0xffff);
            bits = 0;
            return masked.toString(16).padStart(4, "0");
        })
        .join(":")
        .toLowerCase();
}

/** The client address of a request, or null when none can be believed. */
export function clientAddress(headers: Headers): string | null {
    const forwarded = headers.get("x-forwarded-for");
    if (typeof forwarded === "string") {
        const hops = forwarded
            .split(",")
            .map((hop) => hop.trim())
            .filter(Boolean);
        const only = hops.length === 1 ? hops[0]! : null;
        if (only && (isIPv4(only) || plainIPv6(only))) return normalizeAddress(only);
    }
    return inDevelopmentOrTest() ? "127.0.0.1" : null;
}

/** The path a rule is matched against: the auth prefix and trailing slashes removed. */
export function normalizedPath(url: string, basePath: string): string {
    let pathname: string;
    try {
        pathname = new URL(url).pathname.replace(/\/+$/, "") || "/";
    } catch {
        return "/";
    }
    const base = basePath.replace(/\/+$/, "");
    if (base === "") return pathname;
    if (pathname === base) return "/";
    if (pathname.startsWith(`${base}/`))
        return pathname.slice(base.length).replace(/\/+$/, "") || "/";
    return pathname;
}

const MAX_ENTRIES = 100_000;
const SWEEP_INTERVAL_MS = 60_000;

interface Entry {
    count: number;
    lastRequest: number;
    expiresAt: number;
    /** Counted under a rule stricter than the default; evicted last. */
    strict: boolean;
}

export interface RateLimiterOptions {
    readonly basePath: string;
    readonly enabled?: boolean;
    readonly rule?: RateLimitRule;
    /** Plugin rules in plugin order; the first match wins over the special rules. */
    readonly pluginRules?: readonly PathRule[];
    readonly now?: () => number;
    /** How many buckets are held before the least recently used are dropped. */
    readonly maxEntries?: number;
}

export interface RateLimiter {
    /** A 429 for a request over its limit, or null to let it through. */
    check(request: Request): Response | null;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
    const enabled = options.enabled ?? RATE_LIMIT_ON_BY_DEFAULT;
    const base = options.rule ?? DEFAULT_RULE;
    const now = options.now ?? Date.now;
    const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? MAX_ENTRIES));
    const shrinkTo = Math.max(1, Math.floor(maxEntries * 0.9));
    const entries = new Map<string, Entry>();
    let nextSweep = 0;

    const sweepExpired = (at: number) => {
        for (const [key, entry] of entries) if (at >= entry.expiresAt) entries.delete(key);
        nextSweep = at + SWEEP_INTERVAL_MS;
    };

    const evictLeastRecent = (keep: (entry: Entry) => boolean) => {
        for (const [key, entry] of entries) {
            if (entries.size <= shrinkTo) return;
            if (!keep(entry)) entries.delete(key);
        }
    };

    const touch = (key: string, entry: Entry, at: number) => {
        entries.delete(key);
        entries.set(key, entry);
        if (at >= nextSweep) sweepExpired(at);
        if (entries.size <= maxEntries) return;
        sweepExpired(at);
        evictLeastRecent((held) => held.strict);
        evictLeastRecent(() => false);
    };

    const ruleFor = (path: string): RateLimitRule => {
        let rule: RateLimitRule = base;
        const special = SPECIAL_RULES.find((candidate) => candidate.matches(path));
        if (special) rule = special;
        const plugin = options.pluginRules?.find((candidate) => candidate.matches(path));
        return plugin ?? rule;
    };

    return {
        check(request) {
            if (!enabled) return null;
            const path = normalizedPath(request.url, options.basePath);
            const key = `${clientAddress(request.headers) ?? "no-trusted-ip"}|${path}`;
            const rule = ruleFor(path);
            const at = now();
            const held = entries.get(key);
            const live = held && at < held.expiresAt ? held : undefined;
            const windowMs = rule.window * 1000;
            let next: { count: number; lastRequest: number };
            if (!live || at - live.lastRequest >= windowMs) next = { count: 1, lastRequest: at };
            else if (live.count >= rule.max) {
                touch(key, live, at);
                const retryAfter = Math.ceil((live.lastRequest + windowMs - at) / 1000);
                return refusal(retryAfter);
            } else next = { count: live.count + 1, lastRequest: at };
            touch(key, { ...next, expiresAt: at + windowMs, strict: rule !== base }, at);
            return null;
        }
    };
}

function refusal(retryAfter: number): Response {
    return new Response(JSON.stringify({ message: "Too many requests. Please try again later." }), {
        status: 429,
        statusText: "Too Many Requests",
        headers: { "Content-Type": "application/json", "X-Retry-After": retryAfter.toString() }
    });
}
