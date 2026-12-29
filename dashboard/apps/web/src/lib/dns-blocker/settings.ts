/**
 * What the network filter is told to do, as the operator chose it.
 *
 * Pure and client-safe: the settings screen validates against the same schema
 * the save path does, and the configuration renderer (`render.ts`) reads only
 * this shape. Stored as one JSON value on the app's install row, and read back
 * through `readDnsSettings`, which accepts anything - a row written by an older
 * screen, or by hand - and returns a whole, valid value.
 */

import { z } from "zod";
import { listEntryKey } from "@/lib/list-entry";

/**
 * A name that is always blocked, so Polaris can ask the blocker for it and tell
 * from the answer that blocking is on. Under `.invalid`, which no resolver on
 * the internet will ever answer (RFC 6761), so nothing real is ever caught.
 * The question is Polaris's own, so the query log and its counts leave it out.
 */
export const DNS_CHECK_NAME = "blocking-check.polaris.invalid";

/** The app that puts the Network filter screen here. Runs nothing itself. */
export const DNS_BLOCKER_APP = "dns-blocker";
/** The DNS server it starts when blocking is turned on. */
export const DNS_ENGINE_APP = "dns-blocker-engine";

/** The kinds of list a source belongs to. Each is its own group in the engine,
 *  so a category is switched on or off as a whole. */
export const DNS_CATEGORIES = [
    "ads",
    "trackers",
    "malware",
    "adult",
    "gambling",
    "social"
] as const;
export type DnsCategory = (typeof DNS_CATEGORIES)[number];

/** A blocklist Polaris offers by name. */
export interface DnsListSource {
    readonly id: string;
    readonly name: string;
    readonly category: DnsCategory;
    readonly url: string;
    /** On for a fresh install. */
    readonly recommended: boolean;
}

/**
 * The lists offered without typing an address. Each address was checked to
 * answer before it was written here; all are domain lists (one name, or
 * `*.name`, per line) or hosts files, the two formats the engine reads.
 */
export const DNS_LIST_SOURCES: readonly DnsListSource[] = [
    {
        id: "hagezi-pro",
        name: "HaGeZi Pro",
        category: "ads",
        url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/pro-onlydomains.txt",
        recommended: true
    },
    {
        id: "stevenblack",
        name: "StevenBlack hosts",
        category: "ads",
        url: "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts",
        recommended: false
    },
    {
        id: "oisd-big",
        name: "OISD big",
        category: "ads",
        url: "https://big.oisd.nl/domainswild",
        recommended: false
    },
    {
        id: "hagezi-popupads",
        name: "HaGeZi pop-up ads",
        category: "ads",
        url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/popupads-onlydomains.txt",
        recommended: false
    },
    {
        id: "hagezi-native-windows",
        name: "HaGeZi Windows and Office telemetry",
        category: "trackers",
        url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/native.winoffice-onlydomains.txt",
        recommended: false
    },
    {
        id: "hagezi-tif",
        name: "HaGeZi threat intelligence",
        category: "malware",
        url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/tif-onlydomains.txt",
        recommended: true
    },
    {
        id: "hagezi-nsfw",
        name: "HaGeZi adult",
        category: "adult",
        url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/nsfw-onlydomains.txt",
        recommended: false
    },
    {
        id: "oisd-nsfw",
        name: "OISD adult",
        category: "adult",
        url: "https://nsfw.oisd.nl/domainswild",
        recommended: false
    },
    {
        id: "hagezi-gambling",
        name: "HaGeZi gambling",
        category: "gambling",
        url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/gambling-onlydomains.txt",
        recommended: false
    },
    {
        id: "hagezi-social",
        name: "HaGeZi social networks",
        category: "social",
        url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/social-onlydomains.txt",
        recommended: false
    }
];

/** The groups the public services registry files its services under, in the
 *  order the screen lists them. A group it adds later is listed after these. */
export const DNS_SERVICE_GROUPS = [
    "social_network",
    "messenger",
    "streaming",
    "gaming",
    "ai",
    "dating",
    "gambling",
    "shopping",
    "software",
    "hosting",
    "cdn",
    "privacy"
] as const;

/** A service that can be blocked by name, each its own list in the engine. */
export interface DnsService {
    /** The service's id in the public registry its domains are read from. */
    readonly id: string;
    readonly name: string;
    /** The registry's group, such as "gaming". */
    readonly group: string;
}

/**
 * The services offered before the registry's whole catalog has been read
 * (`services-catalog.ts`), and when it cannot be. Only names and ids live here:
 * the domains each one uses are downloaded from AdGuard's public services
 * registry when the settings are saved (`services-registry.ts`), and stored
 * with them. Every id was checked to be in that registry before it was written.
 */
export const DNS_SERVICES: readonly DnsService[] = [
    { id: "facebook", name: "Facebook", group: "social_network" },
    { id: "instagram", name: "Instagram", group: "social_network" },
    { id: "tiktok", name: "TikTok", group: "social_network" },
    { id: "snapchat", name: "Snapchat", group: "social_network" },
    { id: "twitter", name: "X (Twitter)", group: "social_network" },
    { id: "reddit", name: "Reddit", group: "social_network" },
    { id: "pinterest", name: "Pinterest", group: "social_network" },
    { id: "linkedin", name: "LinkedIn", group: "social_network" },
    { id: "tumblr", name: "Tumblr", group: "social_network" },
    { id: "bluesky", name: "Bluesky", group: "social_network" },
    { id: "whatsapp", name: "WhatsApp", group: "messenger" },
    { id: "telegram", name: "Telegram", group: "messenger" },
    { id: "discord", name: "Discord", group: "social_network" },
    { id: "signal", name: "Signal", group: "messenger" },
    { id: "youtube", name: "YouTube", group: "streaming" },
    { id: "netflix", name: "Netflix", group: "streaming" },
    { id: "twitch", name: "Twitch", group: "streaming" },
    { id: "disneyplus", name: "Disney+", group: "streaming" },
    { id: "hbomax", name: "HBO Max", group: "streaming" },
    { id: "amazon_streaming", name: "Prime Video", group: "streaming" },
    { id: "spotify", name: "Spotify", group: "streaming" },
    { id: "roblox", name: "Roblox", group: "gaming" },
    { id: "epic_games", name: "Epic Games (Fortnite)", group: "gaming" },
    { id: "minecraft", name: "Minecraft", group: "gaming" },
    { id: "steam", name: "Steam", group: "gaming" },
    { id: "playstation", name: "PlayStation", group: "gaming" },
    { id: "xboxlive", name: "Xbox Live", group: "gaming" },
    { id: "nintendo", name: "Nintendo", group: "gaming" },
    { id: "leagueoflegends", name: "League of Legends", group: "gaming" },
    { id: "chatgpt", name: "ChatGPT", group: "ai" },
    { id: "tinder", name: "Tinder", group: "dating" },
    { id: "onlyfans", name: "OnlyFans", group: "social_network" }
];

/** An id or a group as the registry writes them. */
export const DNS_SERVICE_ID = /^[a-z0-9_]{1,64}$/;

/** The engine's list group for a service. */
export function dnsServiceList(id: string): string {
    return `service-${id}`;
}

/** The engine's list group for every service of a registry group. */
export function dnsServiceCategoryList(category: string): string {
    return `services-${category}`;
}

/** A list name without the mark of a device group's own copy (`adult--2`). */
export function dnsBaseList(list: string): string {
    return list.replace(/--\d+$/, "");
}

/** Ids as stored: well formed, each once. */
const serviceIdsSchema = (max: number) =>
    z
        .array(z.string().max(64))
        .max(max)
        .transform((ids) => [...new Set(ids)].filter((id) => DNS_SERVICE_ID.test(id)));

/** A resolver the blocker forwards allowed names to. */
export interface DnsUpstreamPreset {
    readonly id: string;
    readonly name: string;
    /** In the engine's own resolver syntax: plain, `tcp-tls:` (DoT) or `https://` (DoH). */
    readonly servers: readonly string[];
    /** Plain addresses used once, to find the encrypted resolvers' own addresses. */
    readonly bootstrap: readonly string[];
}

export const DNS_UPSTREAM_PRESETS: readonly DnsUpstreamPreset[] = [
    {
        id: "cloudflare",
        name: "Cloudflare",
        servers: ["https://cloudflare-dns.com/dns-query", "tcp-tls:one.one.one.one:853"],
        bootstrap: ["1.1.1.1", "1.0.0.1"]
    },
    {
        id: "quad9",
        name: "Quad9",
        servers: ["https://dns.quad9.net/dns-query", "tcp-tls:dns.quad9.net:853"],
        bootstrap: ["9.9.9.9", "149.112.112.112"]
    },
    {
        id: "google",
        name: "Google",
        servers: ["https://dns.google/dns-query", "tcp-tls:dns.google:853"],
        bootstrap: ["8.8.8.8", "8.8.4.4"]
    },
    {
        id: "plain-cloudflare",
        name: "Cloudflare (unencrypted)",
        servers: ["1.1.1.1", "1.0.0.1"],
        bootstrap: []
    }
];

/** Ceilings that keep the rendered configuration inside one environment value. */
export const DNS_LIMITS = {
    rules: 1000,
    customLists: 30,
    records: 200,
    upstreams: 8,
    clientGroups: 20,
    groupNetworks: 64,
    devices: 200,
    forwards: 50,
    groupClients: 50,
    schedules: 20,
    /** Hours of its own a device group can have. */
    groupSchedules: 10,
    /** Services blocked by name, and registry groups blocked whole. */
    services: 500,
    serviceCategories: 40,
    /** Names one registry group's services may block together. */
    categoryDomains: 20000,
    /** Names one service may block; the largest in the registry has under 500. */
    serviceDomains: 1000,
    /** Days of lookups the engine keeps, which is as far back as the screen reads. */
    logDays: 30
} as const;

const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

/** Lower-cased, trimmed, with a trailing dot and any scheme, path or port taken
 *  off, so `https://Example.com:8443/x` and `example.com.` are the same rule. */
export function normalizeDnsName(text: string): string {
    let value = text.trim().toLowerCase();
    value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    value = value.split(/[/?#]/)[0] ?? "";
    value = value.replace(/:\d{1,5}$/, "");
    return value.replace(/\.$/, "");
}

/** Rules are written one per line, so a rule cannot hold a line break of its own. */
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Constructs the engine's regular expressions (Go RE2) do not have. */
const NOT_RE2 = /\(\?[=!<]|\\[1-9]/;

/**
 * One allow or block rule, normalized, or null when it is not one.
 *
 * Four shapes: an exact name (`ads.example.com`), a name with everything
 * under it (`*.example.com`), a name with any ending (`google.*`, for
 * google.com, google.es, google.co.uk and what is under them), or a regular
 * expression between slashes (`/^ads?[0-9]*\./`). The engine reads the first
 * two and the last as they are; the any-ending shape is written for it as a
 * pattern (`engineRule` in `rules.ts`).
 */
export function normalizeDnsRule(text: string): string | null {
    const trimmed = text.trim();
    if (CONTROL.test(trimmed)) return null;
    if (trimmed.length > 2 && trimmed.startsWith("/") && trimmed.endsWith("/")) {
        const body = trimmed.slice(1, -1);
        if (body.length > 253 || NOT_RE2.test(body)) return null;
        try {
            new RegExp(body);
        } catch {
            return null;
        }
        return trimmed;
    }
    const name = normalizeDnsName(trimmed);
    if (name.startsWith("*.")) return HOSTNAME.test(name.slice(2)) ? name : null;
    if (name.endsWith(".*")) return HOSTNAME.test(name.slice(0, -2)) ? name : null;
    return HOSTNAME.test(name) ? name : null;
}

/** A resolver typed by hand, or null when the engine would not read it. */
export function normalizeUpstream(text: string): string | null {
    const value = text.trim();
    if (value.length === 0 || value.length > 253) return null;
    if (/^https:\/\/[^\s/]+(\/[^\s]*)?$/i.test(value)) {
        try {
            const url = new URL(value);
            return url.protocol === "https:" ? value : null;
        } catch {
            return null;
        }
    }
    const tls = /^tcp-tls:([^\s:]+)(:(\d{1,5}))?$/i.exec(value);
    const tlsHost = tls?.[1];
    if (tlsHost) return HOSTNAME.test(tlsHost.toLowerCase()) || IPV4.test(tlsHost) ? value : null;
    const plain = /^([^\s:]+)(:(\d{1,5}))?$/.exec(value);
    if (plain?.[1] && IPV4.test(plain[1])) {
        const port = plain[3] ? Number(plain[3]) : 53;
        return port > 0 && port < 65536 ? value : null;
    }
    return null;
}

const ruleSchema = z.string().transform((value, ctx) => {
    const rule = normalizeDnsRule(value);
    if (!rule) {
        ctx.addIssue({ code: "custom", message: "invalidRule" }); // i18n-ignore a key the screen says
        return z.NEVER;
    }
    return rule;
});

const listUrlSchema = z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
        try {
            const url = new URL(value);
            return url.protocol === "https:" || url.protocol === "http:";
        } catch {
            return false;
        }
    }, "invalidUrl");

export const dnsRecordSchema = z.object({
    name: z
        .string()
        .transform((value) => normalizeDnsName(value))
        .refine((value) => HOSTNAME.test(value), "invalidName"),
    address: z
        .string()
        .trim()
        .refine(
            (value) => IPV4.test(value) || (value.includes(":") && IPV6.test(value)),
            "invalidAddress"
        )
});

/** One name pointing at another (a CNAME), answered on this network. */
export const dnsAliasSchema = z.object({
    name: z
        .string()
        .transform((value) => normalizeDnsName(value))
        .refine((value) => HOSTNAME.test(value), "invalidName"),
    target: z
        .string()
        .transform((value) => normalizeDnsName(value))
        .refine((value) => HOSTNAME.test(value), "invalidName")
});

/**
 * Who a client group holds: an address (`192.168.1.20`), a range
 * (`192.168.1.0/24`), or a device name as the router reports it, with `*` for
 * any run of characters (`kids-*`). Normalized, or null when it is none of them.
 */
export function normalizeDnsClient(text: string): string | null {
    const value = text.trim().toLowerCase();
    if (value.length === 0 || value.length > 64 || CONTROL.test(value)) return null;
    const cidr = /^([^/]+)\/(\d{1,3})$/.exec(value);
    if (cidr?.[1] && cidr[2]) {
        const bits = Number(cidr[2]);
        if (IPV4.test(cidr[1])) return bits <= 32 ? value : null;
        return cidr[1].includes(":") && IPV6.test(cidr[1]) && bits <= 128 ? value : null;
    }
    if (IPV4.test(value) || (value.includes(":") && IPV6.test(value))) return value;
    if (value === "default") return null;
    return /^[a-z0-9*](?:[a-z0-9*._-]{0,62})$/.test(value) ? value : null;
}

/** A domain answered by another server, such as the router for `home.lan`. */
export const dnsForwardSchema = z.object({
    domain: z
        .string()
        .transform((value) => normalizeDnsName(value))
        .refine((value) => HOSTNAME.test(value), "invalidName"),
    server: z
        .string()
        .transform((value) => normalizeUpstream(value) ?? "")
        .refine((value) => value !== "", "invalidUpstream")
});

/** A device named by hand: the name the log shows and a group can hold. */
export const dnsDeviceSchema = z.object({
    name: z
        .string()
        .trim()
        .toLowerCase()
        .refine((value) => /^[a-z0-9](?:[a-z0-9._-]{0,62})$/.test(value), "invalidDeviceName"),
    address: z
        .string()
        .trim()
        .toLowerCase()
        .refine(
            (value) => IPV4.test(value) || (value.includes(":") && IPV6.test(value)),
            "invalidDeviceAddress"
        )
});

/** The engine's weekday names, Monday first as the screen lists them. */
export const DNS_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type DnsWeekday = (typeof DNS_WEEKDAYS)[number];

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A list group a schedule can switch: a category, or a service's own list. */
const LIST_GROUP = /^[a-z0-9_-]{1,80}$/;

/** Whether the runtime knows `zone` as an IANA time zone (`Europe/Madrid`). */
export function isTimeZone(zone: string): boolean {
    if (zone.length === 0 || zone.length > 64) return false;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

/**
 * Hours on some days, in the operator's own time, for some lists: the hours they
 * block (`block`), letting everything through outside them, or the only hours
 * they let through (`allow`), blocking the rest of the week. No start and end is
 * the whole day; an end before the start runs past midnight into the next day.
 */
export const dnsScheduleSchema = z
    .object({
        lists: z
            .array(
                z
                    .string()
                    .refine((value) => LIST_GROUP.test(value) && value !== "default", "invalidList")
            )
            .min(1)
            .max(40)
            .transform((lists) => [...new Set(lists)]),
        days: z
            .array(z.enum(DNS_WEEKDAYS))
            .min(1, "noDays")
            .max(7)
            .transform((days) => DNS_WEEKDAYS.filter((day) => days.includes(day))),
        start: z.string().refine((value) => value === "" || TIME_OF_DAY.test(value), "invalidTime"),
        end: z.string().refine((value) => value === "" || TIME_OF_DAY.test(value), "invalidTime"),
        /** Missing on a schedule saved before there was a choice. */
        mode: z.enum(["block", "allow"]).default("block")
    })
    .superRefine((schedule, ctx) => {
        if ((schedule.start === "") !== (schedule.end === ""))
            ctx.addIssue({ code: "custom", path: ["end"], message: "timePair" }); // i18n-ignore a key the screen says
        else if (schedule.start !== "" && schedule.start === schedule.end)
            ctx.addIssue({ code: "custom", path: ["end"], message: "sameTime" }); // i18n-ignore a key the screen says
    });

const clientSchema = z.string().transform((value, ctx) => {
    const client = normalizeDnsClient(value);
    if (!client) {
        ctx.addIssue({ code: "custom", message: "invalidClient" }); // i18n-ignore a key the screen says
        return z.NEVER;
    }
    return client;
});

/** Some devices that block a different set of categories from everybody else. */
export const dnsClientGroupSchema = z
    .object({
    name: z.string().trim().min(1).max(40),
    clients: z.array(clientSchema).max(DNS_LIMITS.groupClients),
    /** Whole networks (IPv4 ranges) this group is for. A group of devices wins
     *  over the group of the network they are on. */
    networks: z
        .array(z.string().regex(/^(\d{1,3}\.){3}\d{1,3}\/([0-9]|[12]\d|3[0-2])$/))
        .max(DNS_LIMITS.groupNetworks)
        .optional(),
    categories: z.array(z.enum(DNS_CATEGORIES)).max(DNS_CATEGORIES.length),
    /** Services this group blocks besides its categories. Missing on a group
     *  saved before services existed. */
    services: serviceIdsSchema(DNS_LIMITS.services).default([]),
    /** Registry groups this group blocks whole. */
    serviceCategories: serviceIdsSchema(DNS_LIMITS.serviceCategories).default([]),
    /** This group's own hours, which replace the network's for the lists they name. */
    schedules: z.array(dnsScheduleSchema).max(DNS_LIMITS.groupSchedules).default([])
    })
    .refine((group) => group.clients.length + (group.networks?.length ?? 0) > 0, {
        path: ["clients"],
        message: "invalidClient" // i18n-ignore a key the screen says
    });

export const dnsCustomListSchema = z.object({
    url: listUrlSchema,
    category: z.enum(DNS_CATEGORIES)
});

const upstreamSchema = z.string().transform((value, ctx) => {
    const upstream = normalizeUpstream(value);
    if (!upstream) {
        ctx.addIssue({ code: "custom", message: "invalidUpstream" }); // i18n-ignore a key the screen says
        return z.NEVER;
    }
    return upstream;
});

/** Query types the engine can be told to answer empty, as Pi-hole's "block AAAA". */
export const DNS_DROP_TYPES = ["AAAA", "HTTPS", "ANY"] as const;

/**
 * How the engine itself behaves, beyond what it blocks: how long answers are
 * kept, which query types get an empty answer, what a blocked name answers, and
 * whether a bare name (no dot) is sent out at all. Every default is what the
 * engine ran before these could be set, so an install that never opens them
 * runs exactly as it did.
 */
export const dnsEngineSchema = z
    .object({
        /** Keep every answer at least this long, in minutes; 0 follows its TTL. */
        cacheMinMinutes: z.number().int().min(0).max(1440),
        /** Keep no answer longer than this, in minutes; 0 follows its TTL. */
        cacheMaxMinutes: z.number().int().min(0).max(1440),
        /** Ask again ahead of time for names looked up often. */
        prefetch: z.boolean(),
        dropTypes: z
            .array(z.enum(DNS_DROP_TYPES))
            .max(DNS_DROP_TYPES.length)
            .refine((types) => new Set(types).size === types.length, "duplicate"),
        /** A blocked name answers 0.0.0.0 (zeroIp) or "no such name" (nxDomain). */
        blockReply: z.enum(["zeroIp", "nxDomain"]),
        /** Answer a bare name (no dot) here and never send it upstream. */
        fqdnOnly: z.boolean(),
        /** Check DNSSEC signatures; a forged or broken answer fails instead of resolving. */
        dnssec: z.boolean().default(false)
    })
    .refine(
        (engine) =>
            engine.cacheMaxMinutes === 0 || engine.cacheMinMinutes <= engine.cacheMaxMinutes,
        { message: "cacheRange", path: ["cacheMaxMinutes"] } // i18n-ignore a validation code, worded by the screen
    );

export type DnsEngine = z.infer<typeof dnsEngineSchema>;

export const DEFAULT_DNS_ENGINE: DnsEngine = {
    cacheMinMinutes: 0,
    cacheMaxMinutes: 0,
    prefetch: true,
    dropTypes: [],
    blockReply: "zeroIp",
    fqdnOnly: false,
    dnssec: false
};

/** What the reputation lookups block, one switch per category Dymo answers for
 *  a domain: `fraud` is its fraud verdict, `adult` its NSFW plugin. */
export const DNS_REPUTATION_CATEGORIES = ["fraud", "adult"] as const;
export type DnsReputationCategory = (typeof DNS_REPUTATION_CATEGORIES)[number];

export const dnsReputationSchema = z.object({
    fraud: z.boolean(),
    adult: z.boolean()
});
export type DnsReputation = z.infer<typeof dnsReputationSchema>;

export const DEFAULT_DNS_REPUTATION: DnsReputation = { fraud: false, adult: false };

/** The categories switched on, in their order. */
export function dnsReputationOn(reputation: DnsReputation): DnsReputationCategory[] {
    return DNS_REPUTATION_CATEGORIES.filter((category) => reputation[category]);
}

export const dnsSettingsSchema = z.object({
    /** Ids from `DNS_LIST_SOURCES` that are on. Unknown ids are dropped on read. */
    sources: z.array(z.string().max(64)).max(DNS_LIST_SOURCES.length),
    customLists: z.array(dnsCustomListSchema).max(DNS_LIMITS.customLists),
    /** Names never blocked, whatever a list says. */
    allow: z.array(ruleSchema).max(DNS_LIMITS.rules),
    /** Names always blocked, whatever a list says. */
    deny: z.array(ruleSchema).max(DNS_LIMITS.rules),
    /** A preset id, or "custom" for `customUpstreams`. */
    upstream: z.string().max(64),
    customUpstreams: z.array(upstreamSchema).max(DNS_LIMITS.upstreams),
    /** Names this network answers itself, like `nas.home`. */
    records: z.array(dnsRecordSchema).max(DNS_LIMITS.records),
    /** How often the lists are downloaded again. */
    refreshHours: z.number().int().min(1).max(168),
    /** Names that point at another name (CNAME records). */
    aliases: z.array(dnsAliasSchema).max(DNS_LIMITS.records),
    /** Devices that block other categories than the rest of the network. */
    clientGroups: z.array(dnsClientGroupSchema).max(DNS_LIMITS.clientGroups),
    /** How many days of lookups are kept. */
    logDays: z.number().int().min(1).max(DNS_LIMITS.logDays),
    /** Domains sent to another server instead of the resolvers above. */
    forwards: z.array(dnsForwardSchema).max(DNS_LIMITS.forwards),
    /** Google and Bing answer with explicit results filtered, for every device. */
    safeSearch: z.boolean(),
    /** YouTube's restricted mode for every device, or "off". */
    youtube: z.enum(["off", "moderate", "strict"]),
    /** Devices named by hand, which win over a name the router reports. */
    devices: z.array(dnsDeviceSchema).max(DNS_LIMITS.devices),
    /** When lists block, in `timeZone`. A list with no schedule always blocks. */
    schedules: z.array(dnsScheduleSchema).max(DNS_LIMITS.schedules),
    /** The zone schedules are written in, or "" before one was chosen (UTC). */
    timeZone: z
        .string()
        .trim()
        .refine((value) => value === "" || isTimeZone(value), "invalidTimeZone"),
    /** Services blocked for every device, by their registry id. */
    services: serviceIdsSchema(DNS_LIMITS.services),
    /** Registry groups blocked for every device, services added later included.
     *  Missing on settings saved before groups could be blocked. */
    serviceCategories: serviceIdsSchema(DNS_LIMITS.serviceCategories).default([]),
    /** The names each service blocks, downloaded when the settings were saved.
     *  Written by the save path only, never taken from the screen. */
    serviceDomains: z.record(
        z.string().max(64),
        z.array(z.string().max(256)).max(DNS_LIMITS.serviceDomains)
    ),
    /** The names every service of a blocked registry group uses together.
     *  Written by the save path and the daily refresh, never the screen. */
    serviceCategoryDomains: z
        .record(z.string().max(64), z.array(z.string().max(256)).max(DNS_LIMITS.categoryDomains))
        .default({}),
    /** The router asked for device names (reverse lookups), or "" for none. */
    namesFrom: z
        .string()
        .trim()
        .refine((value) => value === "" || IPV4.test(value), "invalidAddress"),
    engine: dnsEngineSchema,
    /** Domains blocked by what Dymo says about them, per category. Off until
     *  chosen, and only acted on while the Dymo integration has a key. */
    reputation: dnsReputationSchema,
    /** Answer encrypted DNS (DNS over TLS, port 853) for devices that ask for it,
     *  such as a TV set to Private DNS. Off until chosen, so an engine already
     *  running keeps the ports and configuration it has. */
    encryptedDns: z.boolean().default(false),
    /** Polaris never sends a network's devices to the filter on its own. */
    keepNetworkDns: z.boolean().default(false)
});

export type DnsSettings = z.infer<typeof dnsSettingsSchema>;
export type DnsRecord = z.infer<typeof dnsRecordSchema>;
export type DnsCustomList = z.infer<typeof dnsCustomListSchema>;
export type DnsAlias = z.infer<typeof dnsAliasSchema>;
export type DnsClientGroup = z.infer<typeof dnsClientGroupSchema>;
export type DnsDevice = z.infer<typeof dnsDeviceSchema>;

/**
 * Whether the new device list names an address more often than the stored one
 * did: a device added twice, which the Add dialog refuses as it is typed. A list
 * that already held a repeat before this check existed still saves as it is.
 */
export function addsRepeatedDevice(
    next: readonly { address: string }[],
    before: readonly { address: string }[]
): boolean {
    const count = (list: readonly { address: string }[]) => {
        const seen = new Map<string, number>();
        for (const device of list) {
            const key = listEntryKey(device.address);
            seen.set(key, (seen.get(key) ?? 0) + 1);
        }
        return seen;
    };
    const was = count(before);
    return [...count(next)].some(
        ([address, times]) => times > 1 && times > (was.get(address) ?? 0)
    );
}
export type DnsForward = z.infer<typeof dnsForwardSchema>;
export type DnsSchedule = z.infer<typeof dnsScheduleSchema>;

export const DEFAULT_DNS_SETTINGS: DnsSettings = {
    sources: DNS_LIST_SOURCES.filter((source) => source.recommended).map((source) => source.id),
    customLists: [],
    allow: [],
    deny: [],
    upstream: "cloudflare",
    customUpstreams: [],
    records: [],
    refreshHours: 24,
    aliases: [],
    clientGroups: [],
    logDays: 7,
    devices: [],
    forwards: [],
    safeSearch: false,
    youtube: "off",
    schedules: [],
    timeZone: "",
    services: [],
    serviceCategories: [],
    serviceDomains: {},
    serviceCategoryDomains: {},
    namesFrom: "",
    engine: DEFAULT_DNS_ENGINE,
    reputation: DEFAULT_DNS_REPUTATION,
    encryptedDns: false,
    keepNetworkDns: false
};

/** The categories that have a list on, in category order: the only ones the
 *  engine has a group for, so the only ones a schedule can switch. */
export function dnsListedCategories(
    settings: Pick<DnsSettings, "sources" | "customLists">
): DnsCategory[] {
    const on = new Set<DnsCategory>(settings.customLists.map((list) => list.category));
    for (const source of DNS_LIST_SOURCES)
        if (settings.sources.includes(source.id)) on.add(source.category);
    return DNS_CATEGORIES.filter((category) => on.has(category));
}

/** Every service some device blocks by name, for everybody or in a group: the
 *  ones offered from the start in their order, then the rest by id. */
export function dnsServicesInUse(
    settings: Pick<DnsSettings, "services" | "clientGroups">
): string[] {
    const ids = new Set(settings.services);
    for (const group of settings.clientGroups) for (const id of group.services ?? []) ids.add(id);
    const first = DNS_SERVICES.map((service) => service.id).filter((id) => ids.has(id));
    for (const id of first) ids.delete(id);
    return [...first, ...[...ids].sort()];
}

/** Every registry group some device blocks whole. */
export function dnsServiceCategoriesInUse(settings: {
    serviceCategories?: readonly string[];
    clientGroups: readonly { serviceCategories?: readonly string[] }[];
}): string[] {
    const ids = new Set(settings.serviceCategories);
    for (const group of settings.clientGroups)
        for (const id of group.serviceCategories ?? []) ids.add(id);
    return [...ids].sort();
}

/** Whether any hours are set, for everybody or for a device group. */
export function dnsHasSchedules(
    settings: Pick<DnsSettings, "schedules" | "clientGroups">
): boolean {
    return (
        settings.schedules.length > 0 ||
        settings.clientGroups.some((group) => (group.schedules?.length ?? 0) > 0)
    );
}

/** Every list a schedule can switch: the categories with a list on, then the
 *  services and service groups in use. */
export function dnsSchedulableLists(
    settings: Pick<
        DnsSettings,
        "sources" | "customLists" | "services" | "serviceCategories" | "clientGroups"
    >
): string[] {
    return [
        ...dnsListedCategories(settings),
        ...dnsServicesInUse(settings).map(dnsServiceList),
        ...dnsServiceCategoriesInUse(settings).map(dnsServiceCategoryList)
    ];
}

/** Stored names, read back as the engine's own rules. */
function storedNames(record: Record<string, string[]>): Record<string, string[]> {
    return Object.fromEntries(
        Object.entries(record)
            .filter(([id]) => DNS_SERVICE_ID.test(id))
            .map(([id, names]) => [
                id,
                names.flatMap((name) => {
                    const rule = normalizeDnsRule(name);
                    return rule && !rule.startsWith("/") ? [rule] : [];
                })
            ])
    );
}

/**
 * Settings read back from storage, whole whatever was stored.
 *
 * Field by field: one bad field (a rule an older screen let through) falls back
 * to its default instead of throwing the operator's whole configuration away.
 */
export function readDnsSettings(raw: unknown): DnsSettings {
    const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const shape = dnsSettingsSchema.shape;
    const field = <K extends keyof DnsSettings>(key: K): DnsSettings[K] => {
        const parsed = shape[key].safeParse(value[key]);
        return parsed.success ? (parsed.data as DnsSettings[K]) : DEFAULT_DNS_SETTINGS[key];
    };
    const known = new Set(DNS_LIST_SOURCES.map((source) => source.id));
    const upstream = field("upstream");
    const customUpstreams = field("customUpstreams");
    const presetKnown = DNS_UPSTREAM_PRESETS.some((preset) => preset.id === upstream);
    return {
        sources: field("sources").filter((id) => known.has(id)),
        customLists: field("customLists"),
        allow: field("allow"),
        deny: field("deny"),
        upstream:
            presetKnown || (upstream === "custom" && customUpstreams.length > 0)
                ? upstream
                : DEFAULT_DNS_SETTINGS.upstream,
        customUpstreams,
        records: field("records"),
        refreshHours: field("refreshHours"),
        aliases: field("aliases"),
        clientGroups: field("clientGroups"),
        logDays: field("logDays"),
        devices: field("devices"),
        forwards: field("forwards"),
        safeSearch: field("safeSearch"),
        youtube: field("youtube"),
        schedules: field("schedules"),
        timeZone: field("timeZone"),
        services: field("services"),
        serviceCategories: field("serviceCategories"),
        serviceDomains: storedNames(field("serviceDomains")),
        serviceCategoryDomains: storedNames(field("serviceCategoryDomains")),
        namesFrom: field("namesFrom"),
        engine: field("engine"),
        reputation: field("reputation"),
        encryptedDns: field("encryptedDns"),
        keepNetworkDns: field("keepNetworkDns")
    };
}
