/**
 * Turning what a request carries into what a person reading analytics wants to know:
 * which browser, which system, which kind of device, where the visit came from.
 *
 * The browser and system are read by the same code the account's device lists use
 * (`describeClientDetailed`, client-hints aware, with the ua-parser/uap-core rules
 * behind the long tail), so one browser has one name everywhere. What this file adds
 * is the part only analytics needs: telling a crawler from a visitor, and grouping
 * a visit's referrer and campaign tags into a channel.
 *
 * Pure: given the strings, produce the facts.
 */

import { describeClientDetailed, type ClientHints } from "./user-agent.js";
import { classifyChannel, readClickId, type Channel } from "./analytics-channels.js";

export const DEVICE_KINDS = ["desktop", "mobile", "tablet", "tv", "console", "bot", "unknown"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** A visit's channel, or one of the values stored before channels existed. */
export type ReferrerKind = Channel | "search" | "social" | "campaign" | "referral" | "direct";

export interface VisitAgent {
    readonly browser: string;
    readonly os: string;
    readonly device: DeviceKind;
    /** "Chrome 131"; null when the agent names no version. */
    readonly browserVersion?: string | null;
    /** "Android 14", "Windows 11"; null when the agent names no version. */
    readonly osVersion?: string | null;
    /** "Samsung", "Apple"; null when the agent names none. */
    readonly brand?: string | null;
    /** "Galaxy S24", "iPhone"; null when the agent names none. */
    readonly model?: string | null;
}

/** The client hints a request or the tracker supplied alongside the user agent. */
export interface VisitAgentHints extends ClientHints {
    /** `Sec-CH-UA`. */
    readonly brands?: string | null;
    /** `Sec-CH-UA-Platform`. */
    readonly platform?: string | null;
}

export interface VisitSource {
    readonly kind: ReferrerKind;
    /** Where it came from, as a person would name it: "Google", "example.com", or
     *  the campaign source. Null for a direct visit. */
    readonly source: string | null;
    readonly medium: string | null;
    readonly campaign: string | null;
    /** `utm_term` and `utm_content`, only on a tagged visit. */
    readonly term?: string | null;
    readonly content?: string | null;
}

/**
 * Anything that says it is a bot, plus the ones that do not.
 *
 * Two lists on purpose: the honest half matches a word any crawler puts in its agent
 * string, and the second names the tools that do not announce themselves that way.
 * Order matters - this runs before browser detection, because half of these also
 * claim to be Mozilla.
 */
const BOT_MARKERS = [
    "bot",
    "crawler",
    "spider",
    "slurp",
    "facebookexternalhit",
    "preview",
    "monitor",
    "uptime",
    "pingdom",
    "headlesschrome",
    "phantomjs",
    "puppeteer",
    "playwright",
    "curl/",
    "wget/",
    "python-requests",
    "python-urllib",
    "go-http-client",
    "java/",
    "okhttp",
    "axios/",
    "node-fetch",
    "postman"
];

const UNKNOWN_AGENT: VisitAgent = { browser: "Unknown", os: "Unknown", device: "unknown" };

/** What a user agent, and the hints that came with it, say about the client. */
export function parseVisitAgent(userAgent: string | null | undefined, hints: VisitAgentHints = {}): VisitAgent {
    if (!userAgent || userAgent.trim() === "" || userAgent === "-") return UNKNOWN_AGENT;
    const lower = userAgent.toLowerCase();

    if (BOT_MARKERS.some((marker) => lower.includes(marker))) {
        return { browser: botName(userAgent), os: "Unknown", device: "bot" };
    }

    const client = describeClientDetailed(userAgent, hints.brands, hints.platform, hints);
    if (client.deviceType === "bot") return { browser: botName(userAgent), os: "Unknown", device: "bot" };

    const browser = client.browser === "Browser" ? "Unknown" : client.browser;
    // An iPad says iOS in the account lists; analytics keeps the two apart.
    const os = client.os === "Unknown OS" ? "Unknown" : client.os === "iOS" && /iPad/.test(userAgent) ? "iPadOS" : client.os;
    return {
        browser,
        os,
        device: client.deviceType,
        browserVersion: versioned(browser, client.browserVersion),
        osVersion: versioned(os, client.osVersion),
        brand: client.deviceBrand,
        model: client.deviceModel
    };
}

function versioned(name: string, version: string | null): string | null {
    if (!version || name === "Unknown") return null;
    // Phones move a major version a year; the minor splits one release into rows.
    const shown = /^(?:iOS|iPadOS|Android)$/.test(name) ? (version.split(".")[0] ?? version) : version;
    return `${name} ${shown}`;
}

/** The bot's own name where it gives one, so the breakdown says "Googlebot" rather
 *  than lumping every crawler under one row. */
function botName(userAgent: string): string {
    const named = /([A-Za-z][A-Za-z0-9._-]*(?:bot|crawler|spider))/i.exec(userAgent);
    if (named?.[1]) return named[1];
    const tool = /^([A-Za-z][A-Za-z0-9._-]*)\//.exec(userAgent.trim());
    return tool?.[1] ?? "Bot";
}

const DIRECT: VisitSource = { kind: "direct", source: null, medium: null, campaign: null };

/** A hostname as a site is compared: lower case, no `www.`. */
function plainHost(host: string): string {
    return host.toLowerCase().replace(/^www\./, "");
}

/** Whether `host` is the site itself or one of its subdomains (or its parent). */
function isInternal(host: string, self: string): boolean {
    if (host === self) return true;
    const longer = host.length > self.length ? host : self;
    const shorter = longer === host ? self : host;
    // Both need a dot: `com` is nobody's parent site.
    return shorter.includes(".") && longer.endsWith(`.${shorter}`);
}

/**
 * Where a visit came from, as a channel.
 *
 * A campaign tag wins over the referrer, because that is the point of tagging one:
 * a newsletter link opened from Gmail is the newsletter, not Gmail. `self` is the
 * site's own hostname, so links from it and from its subdomains are not counted as
 * referrals from itself.
 */
export function parseVisitSource(
    referrer: string | null | undefined,
    query?: string | null,
    self?: string | null
): VisitSource {
    const params = readParams(query);
    const utmSource = (params?.get("utm_source") ?? params?.get("ref") ?? "").trim().slice(0, 120) || null;
    const utmMedium = (params?.get("utm_medium") ?? "").trim().slice(0, 120) || null;
    const campaign = (params?.get("utm_campaign") ?? "").trim().slice(0, 120) || null;
    const clickId = params ? readClickId(params) : null;

    let host: string | null = null;
    if (referrer && referrer !== "-" && referrer.trim() !== "") {
        try {
            host = plainHost(new URL(referrer).hostname) || null;
        } catch {
            host = null;
        }
    }
    if (host !== null && self && isInternal(host, plainHost(self))) host = null;

    if (!utmSource && !utmMedium && !campaign && !clickId && host === null) return DIRECT;

    const { channel, sender } = classifyChannel({ referrerHost: host, utmSource, utmMedium, clickId });
    const tagged = Boolean(utmSource || utmMedium || campaign);
    return {
        kind: channel,
        source: utmSource ?? sender?.name ?? clickId?.source ?? host,
        medium: utmMedium ?? (tagged ? null : (clickId?.medium ?? impliedMedium(channel))),
        campaign,
        term: tagged ? params?.get("utm_term")?.slice(0, 120) || null : null,
        content: tagged ? params?.get("utm_content")?.slice(0, 120) || null : null
    };
}

/** The medium an untagged visit is filed under, as a tag would have named it. */
function impliedMedium(channel: Channel): string | null {
    switch (channel) {
        case "organic-search":
        case "ai-assistant":
            return "organic";
        case "organic-social":
        case "organic-video":
            return "social";
        case "email":
            return "email";
        case "referral":
            return "referral";
        default:
            return null;
    }
}

function readParams(query: string | null | undefined): URLSearchParams | null {
    if (!query) return null;
    try {
        return new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
    } catch {
        return null;
    }
}
/** How a site folds the ids in its paths. Both fields are optional so a caller that knows nothing gets the default. */
export interface PathGrouping {
    /** Replace id-like segments with `:id`. On unless a site says otherwise. */
    readonly collapse?: boolean;
    /** The site's own patterns: a path prefix where `*` stands for one segment to fold. */
    readonly patterns?: readonly string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALNUM_TOKEN = /^[A-Za-z0-9]{16,}$/;
const URL_TOKEN = /^[A-Za-z0-9_-]{22,}$/;

/**
 * Whether one path segment is an identifier rather than a page name: a number, a
 * uuid, a long hex string, or an opaque token (cuid, ULID, nanoid, base62/64). A token
 * must mix letters and digits, so a long word is never folded; the one with `-` or `_`
 * must also mix upper and lower case, so a long slug is never folded.
 */
export function isIdSegment(segment: string): boolean {
    if (segment === "") return false;
    if (/^\d+$/.test(segment)) return true;
    if (UUID.test(segment)) return true;
    if (/^[0-9a-f]{16,}$/i.test(segment)) return true;
    const hasDigit = /\d/.test(segment);
    const hasLetter = /[A-Za-z]/.test(segment);
    if (ALNUM_TOKEN.test(segment)) return hasDigit && hasLetter;
    if (URL_TOKEN.test(segment)) return hasDigit && /[a-z]/.test(segment) && /[A-Z]/.test(segment);
    return false;
}

/** Whether a custom pattern ("/orders/*") folds the segment at `index` of `segments`. */
function patternFolds(pattern: string, segments: readonly string[], index: number): boolean {
    const parts = pattern.split("/").filter((part) => part !== "");
    if (parts.length === 0 || parts.length > segments.length - 1) return false;
    const offset = 1;
    for (let at = 0; at < parts.length; at += 1) {
        const part = parts[at]!;
        const actual = segments[at + offset]!;
        if (part !== "*" && part.toLowerCase() !== actual.toLowerCase()) return false;
        if (at + offset === index && part !== "*") return false;
    }
    return index - offset < parts.length && parts[index - offset] === "*";
}

/**
 * A path reduced to the route it belongs to, so /post/1 and /post/2 are one row.
 *
 * Only the segments that are obviously an identifier are replaced (see
 * `isIdSegment`). Guessing harder than that turns /about into a placeholder, and a
 * breakdown that hides the page names is worse than one with a few extra rows in it.
 */
export function groupVisitPath(path: string, grouping: PathGrouping = {}): string {
    const clean = (path.split(/[?#]/)[0] ?? "/").replace(/\/+$/, "") || "/";
    const segments = clean.split("/");
    const collapse = grouping.collapse !== false;
    const patterns = grouping.patterns ?? [];
    const grouped = segments
        .map((segment, index) => {
            if (segment === "") return segment;
            if (patterns.some((pattern) => patternFolds(pattern, segments, index))) return ":id";
            if (collapse && isIdSegment(segment)) return ":id";
            return segment;
        })
        .join("/");
    return grouped === "" ? "/" : grouped;
}
