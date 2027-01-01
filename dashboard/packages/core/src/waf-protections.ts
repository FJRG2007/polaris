/**
 * The firewall's protections beyond rules: how often an address may ask, who may use the
 * images, which automated clients are welcome, and what happens to a password that is
 * already public.
 *
 * One object per scope rather than a column each. They travel together from the screen to
 * the edge, every route builder passes them on without looking inside, and a protection
 * added later is a key here instead of a change in each of those places.
 *
 * Each one is off until somebody turns it on, and says nothing in the header when it is.
 * Across scopes a protection only ever gets stricter (`mergeWafProtections`), the way
 * every other refusal does: what a broader scope turned on, a narrower one cannot undo.
 *
 * Pure and I/O-free, because the guard runs it on every request.
 */

import { z } from "zod";
import { wafEndpointSchema, WAF_ENDPOINTS_MAX } from "./waf-endpoints.js";
import { browserIntegrityFailure, type WafIntegrityHeaders } from "./waf-integrity.js";

/** Most rate limits one scope may hold, and most a route may carry once merged. */
export const WAF_RATE_LIMITS_MAX = 10;
const MERGED_LIMITS_MAX = 20;
/** Sites a scope lets use its images. */
export const WAF_HOTLINK_SITES_MAX = 50;
/** Sign-in addresses a scope names beyond the ones recognized by themselves. */
export const WAF_LOGIN_PATHS_MAX = 20;

/** The windows a limit can count over, in seconds. */
export const WAF_RATE_WINDOWS = [10, 60, 300, 600, 3600] as const;
/** How long an address that went over waits, in seconds. */
export const WAF_RATE_BLOCKS = [60, 300, 600, 3600, 86_400] as const;
/** How long a passed browser check lasts, in minutes. */
export const WAF_CHALLENGE_MINUTES = [5, 15, 30, 60, 240, 480, 1440, 10_080] as const;

export const WAF_RATE_ACTIONS = ["block", "challenge"] as const;
export type WafRateAction = (typeof WAF_RATE_ACTIONS)[number];

/** What a crawler of a language model is for, which is what decides if it is welcome. */
export const WAF_CRAWLER_KINDS = ["training", "search", "assistant", "agent"] as const;
export type WafCrawlerKind = (typeof WAF_CRAWLER_KINDS)[number];

/** `mark` tells the service through a header and lets it decide; `block` refuses. */
export const WAF_LEAKED_ACTIONS = ["off", "mark", "block"] as const;
export type WafLeakedAction = (typeof WAF_LEAKED_ACTIONS)[number];

/** How readily a burst is taken for a flood, and every visitor asked for the browser
 *  check until it passes. */
export const WAF_FLOOD_LEVELS = ["off", "low", "normal", "high"] as const;
export type WafFloodLevel = (typeof WAF_FLOOD_LEVELS)[number];

/** The start of an address on the site: a slash and no spaces, query or fragment. */
const pathPrefix = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^\/[^\s?#]*$/, "Start with / and leave out the query");

/** A hostname as the hotlink list stores it: no scheme, no path, lowercase. */
const siteName = z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/,
        "Enter a site like example.com"
    );

export const wafRateLimitSchema = z.object({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    /** What it counts: everything under this address. `/` is the whole site. */
    path: pathPrefix.default("/"),
    /** Only these methods; none named is all of them. */
    methods: z.array(z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])).max(6).default([]),
    requests: z.number().int().min(1).max(100_000),
    windowSec: z.number().int().min(1).max(3600),
    action: z.enum(WAF_RATE_ACTIONS).default("block"),
    blockSec: z.number().int().min(10).max(86_400).default(600)
});
export type WafRateLimit = z.infer<typeof wafRateLimitSchema>;

export const wafLoginLimitSchema = z.object({
    enabled: z.boolean().default(false),
    /** Sign-in attempts one address gets in the window. */
    requests: z.number().int().min(1).max(1000).default(10),
    windowSec: z.number().int().min(10).max(3600).default(60),
    blockSec: z.number().int().min(10).max(86_400).default(600)
});
export type WafLoginLimit = z.infer<typeof wafLoginLimitSchema>;

const DEFAULT_LOGIN_LIMIT: WafLoginLimit = {
    enabled: false,
    requests: 10,
    windowSec: 60,
    blockSec: 600
};

export const wafProtectionsSchema = z.object({
    /** Minutes a passed browser check lasts. Null leaves it to the scope above. */
    challengeMinutes: z.number().int().min(5).max(10_080).nullable().default(null),
    flood: z.enum(WAF_FLOOD_LEVELS).default("off"),
    /** Only devices holding a certificate this scope issued get in. */
    clientCert: z.boolean().default(false),
    /** Ask clients that behave like a script for the browser check. */
    botFight: z.boolean().default(false),
    /** Ask again once a visitor moves around like a program (`waf-sessions.ts`). */
    sessionWatch: z.boolean().default(false),
    /** The kinds of model crawler refused. */
    crawlers: z.array(z.enum(WAF_CRAWLER_KINDS)).max(WAF_CRAWLER_KINDS.length).default([]),
    /** Feed the refused ones endless made-up pages instead of a refusal. */
    labyrinth: z.boolean().default(false),
    /** Other sites may not show this one's images. */
    hotlink: z.boolean().default(false),
    /** Sites that may anyway, with everything under them. */
    hotlinkAllow: z.array(siteName).max(WAF_HOTLINK_SITES_MAX).default([]),
    loginLimit: wafLoginLimitSchema.default(DEFAULT_LOGIN_LIMIT),
    /** Sign-in addresses the built-in recognition misses. */
    loginPaths: z.array(pathPrefix).max(WAF_LOGIN_PATHS_MAX).default([]),
    /** A sign-in whose password is already public. */
    leaked: z.enum(WAF_LEAKED_ACTIONS).default("off"),
    /** Swap scripts from a host known to have served malware for a safe copy. */
    safeLibraries: z.boolean().default(false),
    /** List what the pages load from other sites, and say when that changes. */
    watchScripts: z.boolean().default(false),
    rateLimits: z.array(wafRateLimitSchema).max(WAF_RATE_LIMITS_MAX).default([]),
    /** The addresses the service answers (`waf-endpoints.ts`). */
    endpoints: z.array(wafEndpointSchema).max(WAF_ENDPOINTS_MAX).default([]),
    /** Refuse every other one. Says nothing while none is listed. */
    knownOnly: z.boolean().default(false)
});
export type WafProtections = z.infer<typeof wafProtectionsSchema>;

/** The state of a scope nobody has configured. */
export const NO_WAF_PROTECTIONS: WafProtections = {
    challengeMinutes: null,
    flood: "off",
    clientCert: false,
    botFight: false,
    sessionWatch: false,
    crawlers: [],
    labyrinth: false,
    hotlink: false,
    hotlinkAllow: [],
    loginLimit: DEFAULT_LOGIN_LIMIT,
    loginPaths: [],
    leaked: "off",
    safeLibraries: false,
    watchScripts: false,
    rateLimits: [],
    endpoints: [],
    knownOnly: false
};

/**
 * Protections as stored or received, never throwing: one part that no longer parses falls
 * back to its own default instead of taking the rest with it.
 */
export function parseWafProtections(value: unknown): WafProtections {
    let raw = value;
    if (typeof raw === "string") {
        try {
            raw = JSON.parse(raw);
        } catch {
            return NO_WAF_PROTECTIONS;
        }
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return NO_WAF_PROTECTIONS;
    const whole = wafProtectionsSchema.safeParse(raw);
    if (whole.success) return whole.data;
    const kept: Record<string, unknown> = {};
    for (const [key, part] of Object.entries(wafProtectionsSchema.shape)) {
        const one = part.safeParse((raw as Record<string, unknown>)[key]);
        if (one.success) kept[key] = one.data;
    }
    // Every rate limit that still reads, rather than none because one does not.
    const limits = (raw as { rateLimits?: unknown }).rateLimits;
    if (!("rateLimits" in kept) && Array.isArray(limits)) {
        kept.rateLimits = limits
            .flatMap((entry) => {
                const one = wafRateLimitSchema.safeParse(entry);
                return one.success ? [one.data] : [];
            })
            .slice(0, WAF_RATE_LIMITS_MAX);
    }
    return { ...NO_WAF_PROTECTIONS, ...(kept as Partial<WafProtections>) };
}

/** Whether anything here is switched on or set, so a scope saying nothing stores nothing. */
export function wafProtectionsSaySomething(value: WafProtections): boolean {
    return JSON.stringify(wafProtectionsSchema.parse(value)) !== JSON.stringify(NO_PARSED);
}

/** Whether the guard has something to do for a route because of these. */
export function wafProtectionsNeedGuard(value: WafProtections | undefined): boolean {
    if (!value) return false;
    return (
        value.clientCert ||
        value.botFight ||
        value.sessionWatch ||
        value.crawlers.length > 0 ||
        value.hotlink ||
        value.loginLimit.enabled ||
        value.leaked !== "off" ||
        value.safeLibraries ||
        (value.knownOnly && value.endpoints.length > 0) ||
        value.rateLimits.some((limit) => limit.enabled)
    );
}

/** Whether they read a request's body or change a response, which only the guard's proxy
 *  can do. Everything else is decided from the request line. */
export function wafProtectionsNeedProxy(value: WafProtections | undefined): boolean {
    if (!value) return false;
    return (
        value.leaked !== "off" ||
        value.safeLibraries ||
        value.watchScripts ||
        (value.labyrinth && value.crawlers.length > 0)
    );
}

const stricter = (one: WafLoginLimit, other: WafLoginLimit): WafLoginLimit => {
    if (!one.enabled) return other;
    if (!other.enabled) return one;
    // Attempts per second, so ten a minute beats twenty in five.
    return one.requests / one.windowSec <= other.requests / other.windowSec ? one : other;
};

/** The scopes' protections as one, broadest first. */
export function mergeWafProtections(scopes: readonly WafProtections[]): WafProtections {
    if (scopes.length === 0) return NO_WAF_PROTECTIONS;
    if (scopes.length === 1) return scopes[0]!;
    return scopes.reduce<WafProtections>(
        (held, next) => ({
            // The one that is a length rather than a refusal: the narrowest scope that
            // names one knows its own visitors best.
            challengeMinutes: next.challengeMinutes ?? held.challengeMinutes,
            flood:
                WAF_FLOOD_LEVELS[
                    Math.max(
                        WAF_FLOOD_LEVELS.indexOf(held.flood),
                        WAF_FLOOD_LEVELS.indexOf(next.flood)
                    )
                ]!,
            clientCert: held.clientCert || next.clientCert,
            botFight: held.botFight || next.botFight,
            sessionWatch: held.sessionWatch || next.sessionWatch,
            crawlers: WAF_CRAWLER_KINDS.filter(
                (kind) => held.crawlers.includes(kind) || next.crawlers.includes(kind)
            ),
            labyrinth: held.labyrinth || next.labyrinth,
            hotlink: held.hotlink || next.hotlink,
            hotlinkAllow: [...new Set([...held.hotlinkAllow, ...next.hotlinkAllow])],
            loginLimit: stricter(held.loginLimit, next.loginLimit),
            loginPaths: [...new Set([...held.loginPaths, ...next.loginPaths])],
            leaked:
                WAF_LEAKED_ACTIONS[
                    Math.max(
                        WAF_LEAKED_ACTIONS.indexOf(held.leaked),
                        WAF_LEAKED_ACTIONS.indexOf(next.leaked)
                    )
                ]!,
            safeLibraries: held.safeLibraries || next.safeLibraries,
            watchScripts: held.watchScripts || next.watchScripts,
            rateLimits: [...held.rateLimits, ...next.rateLimits].slice(0, MERGED_LIMITS_MAX),
            endpoints: [...held.endpoints, ...next.endpoints],
            knownOnly: held.knownOnly || next.knownOnly
        }),
        NO_WAF_PROTECTIONS
    );
}

/* -------------------------------------------------------------------------- */
/* On the wire                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The part of the guard's header these take, or null when they say nothing. Only what
 * differs from the default is sent: the header rides on every request.
 */
export function encodeWafProtections(value: WafProtections | undefined): unknown {
    if (!value) return null;
    const out: Record<string, unknown> = {};
    for (const [key, part] of Object.entries(value)) {
        // Floods are decided by Polaris from the edge's log, never by the guard, and
        // certificates travel in a field of their own (`GuardRule.clientCert`). The
        // addresses go with the address lists.
        if (key === "flood" || key === "clientCert" || key === "endpoints") continue;
        const usual = NO_WAF_PROTECTIONS[key as keyof WafProtections];
        if (JSON.stringify(part) !== JSON.stringify(usual)) out[key] = part;
    }
    const limits = value.rateLimits.filter((limit) => limit.enabled);
    if (limits.length > 0) out.rateLimits = limits;
    else delete out.rateLimits;
    return Object.keys(out).length > 0 ? out : null;
}

/** What `encodeWafProtections` wrote. Merged limits may pass the most one scope takes. */
export function decodeWafProtections(value: unknown): WafProtections | undefined {
    if (value === undefined || value === null) return undefined;
    const limits = (value as { rateLimits?: unknown }).rateLimits;
    const parsed = parseWafProtections({ ...(value as object), rateLimits: [] });
    if (!Array.isArray(limits)) return parsed;
    return {
        ...parsed,
        rateLimits: limits.slice(0, MERGED_LIMITS_MAX).flatMap((entry) => {
            const one = wafRateLimitSchema.safeParse(entry);
            return one.success ? [one.data] : [];
        })
    };
}

/* -------------------------------------------------------------------------- */
/* Deciding                                                                    */
/* -------------------------------------------------------------------------- */

/** The last parts of an address that mean "this is somebody signing in". */
const LOGIN_PARTS = new Set([
    "login",
    "log-in",
    "log_in",
    "signin",
    "sign-in",
    "sign_in",
    "logon",
    "authenticate",
    "session",
    "sessions",
    "wp-login.php",
    "login.php",
    "login.aspx",
    "credentials"
]);

/**
 * Whether a request is an attempt to sign in: something sent to an address that ends the
 * way sign-in addresses do, or to one the owner named. Read from the last two parts, so
 * `/api/auth/sign-in/email` and `/wp-login.php` are both recognized while a page about
 * logins further up is not.
 */
export function isLoginAttempt(
    method: string | null | undefined,
    path: string | null | undefined,
    named: readonly string[] = []
): boolean {
    if ((method ?? "").toUpperCase() !== "POST" || !path) return false;
    if (named.some((prefix) => underPath(path, prefix))) return true;
    const parts = path.toLowerCase().split("/").filter(Boolean);
    return parts.slice(-2).some((part) => LOGIN_PARTS.has(part));
}

/** Whether a path is this one or something below it. `/api` covers `/api/x`, not `/apis`. */
function underPath(path: string, prefix: string): boolean {
    if (prefix === "/") return true;
    const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    return path === base || path.startsWith(`${base}/`);
}

export function rateLimitCounts(
    limit: WafRateLimit,
    method: string | null | undefined,
    path: string | null | undefined
): boolean {
    if (!limit.enabled) return false;
    if (limit.methods.length > 0) {
        if (!(limit.methods as readonly string[]).includes((method ?? "").toUpperCase()))
            return false;
    }
    return underPath(path ?? "/", limit.path);
}

/** Crawlers and agents of language models that say who they are, by what they do. */
const CRAWLERS: Readonly<Record<WafCrawlerKind, readonly string[]>> = {
    training: [
        "gptbot",
        "claudebot",
        "anthropic-ai",
        "claude-web",
        "ccbot",
        "bytespider",
        "meta-externalagent",
        "facebookbot",
        "google-extended",
        "applebot-extended",
        "amazonbot",
        "cohere-ai",
        "cohere-training-data-crawler",
        "diffbot",
        "omgili",
        "ai2bot",
        "imagesiftbot",
        "pangubot",
        "timpibot",
        "genomecrawlerd"
    ],
    search: [
        "oai-searchbot",
        "claude-searchbot",
        "perplexitybot",
        "duckassistbot",
        "youbot",
        "petalbot"
    ],
    assistant: [
        "chatgpt-user",
        "claude-user",
        "perplexity-user",
        "mistralai-user",
        "meta-externalfetcher",
        "gemini-deep-research"
    ],
    agent: ["chatgpt-agent", "novaact", "operator", "manus-user", "google-agent", "devin"]
};

/** Which kind of model crawler a user agent says it is, or null. */
export function crawlerKind(userAgent: string | null | undefined): WafCrawlerKind | null {
    return crawlerOf(userAgent)?.kind ?? null;
}

/** The model crawler a user agent says it is, by the name in the lists above, or null. */
export function crawlerOf(userAgent: string | null | undefined): { readonly name: string; readonly kind: WafCrawlerKind } | null {
    const agent = (userAgent ?? "").toLowerCase();
    if (!agent) return null;
    for (const kind of WAF_CRAWLER_KINDS) {
        const name = CRAWLERS[kind].find((one) => namedIn(agent, one));
        if (name) return { name, kind };
    }
    return null;
}

/** How each crawler spells itself and who runs it, where that is known. */
const CRAWLER_FACES: Readonly<Record<string, readonly [label: string, owner?: string]>> = {
    gptbot: ["GPTBot", "OpenAI"],
    "oai-searchbot": ["OAI-SearchBot", "OpenAI"],
    "chatgpt-user": ["ChatGPT-User", "OpenAI"],
    "chatgpt-agent": ["ChatGPT agent", "OpenAI"],
    operator: ["Operator", "OpenAI"],
    claudebot: ["ClaudeBot", "Anthropic"],
    "claude-searchbot": ["Claude-SearchBot", "Anthropic"],
    "claude-user": ["Claude-User", "Anthropic"],
    "claude-web": ["claude-web", "Anthropic"],
    "anthropic-ai": ["anthropic-ai", "Anthropic"],
    perplexitybot: ["PerplexityBot", "Perplexity"],
    "perplexity-user": ["Perplexity-User", "Perplexity"],
    "google-extended": ["Google-Extended", "Google"],
    "google-agent": ["Google-Agent", "Google"],
    "gemini-deep-research": ["Gemini Deep Research", "Google"],
    "meta-externalagent": ["meta-externalagent", "Meta"],
    "meta-externalfetcher": ["meta-externalfetcher", "Meta"],
    facebookbot: ["FacebookBot", "Meta"],
    "applebot-extended": ["Applebot-Extended", "Apple"],
    amazonbot: ["Amazonbot", "Amazon"],
    novaact: ["NovaAct", "Amazon"],
    bytespider: ["Bytespider", "ByteDance"],
    ccbot: ["CCBot", "Common Crawl"],
    "cohere-ai": ["cohere-ai", "Cohere"],
    "cohere-training-data-crawler": ["cohere-training-data-crawler", "Cohere"],
    "mistralai-user": ["MistralAI-User", "Mistral"],
    duckassistbot: ["DuckAssistBot", "DuckDuckGo"],
    petalbot: ["PetalBot", "Huawei"],
    pangubot: ["PanguBot", "Huawei"],
    ai2bot: ["AI2Bot", "Ai2"],
    diffbot: ["Diffbot", "Diffbot"],
    youbot: ["YouBot", "You.com"],
    devin: ["Devin", "Cognition"]
};

export function crawlerFace(name: string): { readonly label: string; readonly owner: string | null } {
    const face = Object.hasOwn(CRAWLER_FACES, name) ? CRAWLER_FACES[name]! : null;
    return { label: face?.[0] ?? name, owner: face?.[1] ?? null };
}

/** A name inside a user agent as a word of its own: `operator` is not in `cooperator`. */
function namedIn(agent: string, name: string): boolean {
    for (let at = agent.indexOf(name); at >= 0; at = agent.indexOf(name, at + 1)) {
        const before = at === 0 ? "" : agent[at - 1]!;
        const after = agent[at + name.length] ?? "";
        if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    }
    return false;
}

/** Clients nobody browses with. The ones phone apps use are left out on purpose:
 *  they cannot pass a browser check and there is a person behind them. */
const AUTOMATION = [
    "headlesschrome",
    "phantomjs",
    "puppeteer",
    "playwright",
    "selenium",
    "webdriver",
    "python-requests",
    "python-urllib",
    "aiohttp",
    "httpx",
    "scrapy",
    "curl/",
    "wget/",
    "go-http-client",
    "libwww-perl",
    "java/",
    "apache-httpclient",
    "node-fetch",
    "axios/",
    "undici",
    "got (",
    "guzzlehttp",
    "mechanize",
    "httrack",
    "colly"
];

/** Why a client looks like a script rather than a person, or null when it does not. */
export function automationSign(headers: WafIntegrityHeaders): string | null {
    const agent = (headers.userAgent ?? "").toLowerCase();
    const tool = AUTOMATION.find((name) => agent.includes(name));
    if (tool) return "automation tool";
    return browserIntegrityFailure(headers);
}

const IMAGE = /\.(?:avif|bmp|gif|ico|jpe?g|jxl|png|svg|tiff?|webp)$/i;

/**
 * The site showing one of ours' images without leave, or null. No referrer is let
 * through, as every hotlink protection does: privacy tools, apps and a pasted address
 * send none.
 */
export function hotlinkedFrom(
    request: {
        readonly path?: string | null;
        readonly host?: string | null;
        readonly referer?: string | null;
    },
    allowed: readonly string[]
): string | null {
    if (!request.path || !IMAGE.test(request.path) || !request.referer || !request.host)
        return null;
    let from: string;
    try {
        from = new URL(request.referer).hostname.toLowerCase();
    } catch {
        return null;
    }
    const own = request.host.toLowerCase().replace(/:\d+$/, "");
    if (!from || sameSite(from, own)) return null;
    return allowed.some((site) => from === site || from.endsWith(`.${site}`)) ? null : from;
}

/** The same name, or one under the other. */
function sameSite(one: string, other: string): boolean {
    return one === other || one.endsWith(`.${other}`) || other.endsWith(`.${one}`);
}

/* -------------------------------------------------------------------------- */
/* Counting                                                                    */
/* -------------------------------------------------------------------------- */

/** What one address is held to: an IPv4 address, or the /64 a single IPv6 line gets. */
export function rateSubject(ip: string): string {
    if (!ip.includes(":") || ip.includes(".")) return ip;
    const [head = "", tail] = ip.toLowerCase().split("::");
    const left = head === "" ? [] : head.split(":");
    if (tail !== undefined) {
        const right = tail === "" ? [] : tail.split(":");
        while (left.length + right.length < 8) left.push("0");
        left.push(...right);
    }
    return left
        .slice(0, 4)
        .map((part) => part.replace(/^0+(?=.)/, ""))
        .join(":");
}

export interface RateCounter {
    /**
     * Count one request, and say until when (unix seconds) its sender has to wait, or
     * null while it is within the limit.
     */
    take(
        key: string,
        limit: { readonly requests: number; readonly windowSec: number; readonly blockSec: number },
        now: number
    ): number | null;
}

/**
 * Counts in memory, over a sliding window approximated from the current one and the one
 * before it - the usual way to do it with two numbers per sender instead of a timestamp
 * per request.
 *
 * Bounded: past `max` senders the one unseen for longest is forgotten, so a flood from
 * many addresses costs the counter its memory of quiet ones and never the server's.
 */
export function createRateCounter(max = 50_000): RateCounter {
    const seen = new Map<string, { at: number; now: number; before: number; until: number }>();
    return {
        take(key, limit, now) {
            const slot = Math.floor(now / limit.windowSec);
            let entry = seen.get(key);
            if (entry) seen.delete(key);
            else entry = { at: slot, now: 0, before: 0, until: 0 };
            if (seen.size >= max) {
                const oldest = seen.keys().next();
                if (!oldest.done) seen.delete(oldest.value);
            }
            seen.set(key, entry);
            if (entry.until > now) return entry.until;
            if (entry.at !== slot) {
                entry.before = entry.at === slot - 1 ? entry.now : 0;
                entry.now = 0;
                entry.at = slot;
            }
            entry.now += 1;
            const left = 1 - (now % limit.windowSec) / limit.windowSec;
            if (entry.now + entry.before * left <= limit.requests) return null;
            entry.until = now + limit.blockSec;
            entry.now = 0;
            entry.before = 0;
            return entry.until;
        }
    };
}

/** The defaults as the schema writes them, for telling "nothing set" from a choice. */
const NO_PARSED = wafProtectionsSchema.parse({});
