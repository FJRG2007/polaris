/**
 * What a browser says it is: which browser, and which operating system.
 *
 * Every device list on the account is written from this - the sessions, the
 * remembered devices, the passkeys - so one laptop reads the same way wherever
 * it appears. Two lists naming the same machine differently are two lists nobody
 * can reconcile, which on a security screen defeats the point of having them.
 *
 * Both inputs are the caller's to write, so this is a label and never an input
 * to a decision. The reading is coarse for the same reason: a claim is worth
 * repeating at the resolution somebody can recognize their own device by, and no
 * finer.
 *
 * The user-agent on its own cannot name a Chromium browser that rebadges Chrome.
 * Brave, Vivaldi and Arc all report themselves as Chrome deliberately; the
 * client-hints header is where they say who they are. So the hints are preferred
 * when the request carried them, and the user-agent is the fallback for the
 * browsers that send none.
 *
 * The same holds for the operating system, for a blunter reason: a browser put
 * into its device-emulation mode rewrites the user-agent to a phone's and leaves
 * every hint alone, so the string says iPhone while the machine on the desk is a
 * Windows laptop. A device list that repeats that is not merely imprecise - it
 * shows an account holder a session they have never opened, on a platform they do
 * not own, which is exactly the shape of the thing these lists exist to catch. So
 * the platform hint wins where there is one, and the user-agent's version is
 * dropped rather than transplanted when the two name different systems.
 */

import { readUap } from "./ua-uap.js";

export interface ClientReading {
    browser: string;
    /** The major version, as the client stated it, or null when it stated none.
     *  Major only: a table asking "is this browser current" is answered by 131,
     *  and 131.0.6778.86 is four numbers nobody reads. */
    browserVersion: string | null;
    os: string;
    /** The operating system's version, where the claim carries one. Null on
     *  Linux, which names no version, and on anything unrecognized. */
    osVersion: string | null;
    /** "Brave on Windows" - the single string a table cell or a card shows. */
    label: string;
    /**
     * What the user-agent alone said, before the hints were preferred over it.
     *
     * Not for showing - `browser` and `os` above are the reading, and they are
     * the better one. This is for comparing two readings that were not taken the
     * same way. A Chromium that rebadges Chrome names itself only in the hints,
     * so the same Brave reads as "Brave" on a request that carried them and as
     * "Chrome" on one that did not - and anything that treats that as two
     * different browsers is wrong about the commonest browser there is.
     */
    claimedBrowser: string;
    /** The same for the system. */
    claimedOs: string;
}

/** Whether a hinted brand names no browser: empty, the engine every Chromium
 *  shares, or the deliberate nonsense entry they all pad the list with. That one
 *  reads "Not A Brand" with whatever punctuation the release chose, so it is
 *  compared by its letters alone. */
function namesNoBrowser(name: string): boolean {
    const letters = name.replace(/[^a-z]/gi, "").toLowerCase();
    return letters === "" || letters === "chromium" || letters === "notabrand";
}

/**
 * One `"Brand";v="version"` entry: two quoted strings, escapes included. Matched
 * over the whole header rather than split on commas, because a brand may hold a
 * comma or a semicolon and may be empty, and reading a fragment of one as a
 * brand named a browser `;v=`.
 */
const BRAND_ENTRY = /"((?:[^"\\]|\\.)*)"(?:\s*;\s*v\s*=\s*"((?:[^"\\]|\\.)*)")?/g;

/** A hints header is a header. Read a bounded amount of it and no more. */
const MAX_BRANDS = 256;

/**
 * The brands that announce themselves with the vendor attached, against the name
 * everyone else uses for them.
 *
 * The user-agent path already yields the short name for both of these - `Edg/`
 * reads as Edge, `Chrome/` as Chrome - so without this the same browser is named
 * one way when it sent hints and another when it did not. That is the split this
 * module exists to close: one laptop has to read the same way in every list, and
 * anything keyed on the name (a brand mark, a filter) silently misses the half
 * that came in through the other path.
 *
 * A Map rather than an object literal because the key here is header text: a
 * plain object would answer a lookup for `constructor` or `toString` with
 * something off the prototype, and hand back a browser name nobody sent.
 */
const VENDOR_PREFIXED = new Map([
    ["Google Chrome", "Chrome"],
    ["Microsoft Edge", "Edge"]
]);

/**
 * The browser named by a `sec-ch-ua` value, or null when it names none.
 *
 * The version is quoted exactly like the brand is, so the two are read as one
 * entry - reading every quoted string in the header would name browsers after
 * their version numbers.
 */
function brandFromHints(
    brands: string | null | undefined
): { name: string; version: string | null } | null {
    if (!brands) return null;
    for (const [, quoted = "", stated] of brands.slice(0, MAX_BRANDS).matchAll(BRAND_ENTRY)) {
        const name = quoted.trim();
        if (name.length > 40 || namesNoBrowser(name)) continue;
        // The brand's own version: taken from the header at large it would be
        // the padding entry's made-up number.
        const version = stated?.match(/^\d{1,4}/)?.[0] ?? null;
        return { name: VENDOR_PREFIXED.get(name) ?? name, version };
    }
    return null;
}

/**
 * The browser a user-agent claims, and the token its version is written in.
 *
 * Order matters and is the whole trick: every Chromium keeps `Chrome/` in the
 * string and Safari's token trails all of them, so the narrower claim is tested
 * first and the broadest last. Safari states its own version as `Version/`,
 * because the number after `Safari/` is the engine build and not what anybody
 * calls their browser.
 *
 * A browser writes a different token on each mobile platform, and every one of
 * those trails `Safari/` in the string: iOS forbids any engine but WebKit, so
 * Edge, Opera, Chrome and Firefox there are Safari wearing a name, and each says
 * which name in a token of its own. Miss the token and the row is not merely
 * unnamed, it is named as a competitor - and no hint can correct it, because
 * WebKit sends no `sec-ch-ua` at all. So every token a browser answers to is
 * grouped with its desktop entry and ahead of any broader claim, and `Safari/`
 * stays last as the claim nothing narrower matched. Keeping a browser's own
 * tokens together and above `Chrome/` and `Firefox/` is what makes the order
 * hold on its own: a mobile string that later starts carrying the broad token
 * too would otherwise be read as whichever browser it merely embeds.
 */
const BROWSERS: readonly {
    readonly test: RegExp;
    readonly name: string;
    readonly version: RegExp;
}[] = [
    { test: /\bEdg\//, name: "Edge", version: /\bEdg\/(\d{1,4})/ },
    { test: /\bEdgA\//, name: "Edge", version: /\bEdgA\/(\d{1,4})/ },
    { test: /\bEdgiOS\//, name: "Edge", version: /\bEdgiOS\/(\d{1,4})/ },
    { test: /\bOPR\//, name: "Opera", version: /\bOPR\/(\d{1,4})/ },
    { test: /\bOPT\//, name: "Opera", version: /\bOPT\/(\d{1,4})/ },
    { test: /\bOPiOS\//, name: "Opera", version: /\bOPiOS\/(\d{1,4})/ },
    { test: /\bVivaldi\//, name: "Vivaldi", version: /\bVivaldi\/(\d{1,4})/ },
    {
        test: /\bSamsungBrowser\//,
        name: "Samsung Internet",
        version: /\bSamsungBrowser\/(\d{1,4})/
    },
    { test: /\bFxiOS\//, name: "Firefox", version: /\bFxiOS\/(\d{1,4})/ },
    { test: /\bFirefox\//, name: "Firefox", version: /\bFirefox\/(\d{1,4})/ },
    { test: /\bCriOS\//, name: "Chrome", version: /\bCriOS\/(\d{1,4})/ },
    { test: /\bChrome\//, name: "Chrome", version: /\bChrome\/(\d{1,4})/ },
    { test: /\bSafari\//, name: "Safari", version: /\bVersion\/(\d{1,4})/ }
];

/** What the Polaris desktop app is called wherever a device list names it. */
export const POLARIS_DESKTOP = "Polaris Desktop";

/**
 * The Polaris desktop app's own claim. It is an Electron window, so its
 * user-agent carries `Chrome/` like any Chromium - and without this a sign-in
 * from the app reads as "Chrome on Windows", a browser its owner never opened.
 * Electron writes the app's name and version (`Polaris/0.1.15`) and its own
 * `Electron/` token; both are required, so a browser that merely mentions
 * Polaris is not taken for the app. The version is the app's, in full: its
 * major is 0 for now and says nothing on its own.
 */
const DESKTOP_APP = /\bPolaris\/(\d{1,4}(?:\.\d{1,4}){0,2})\b/;
const ELECTRON = /\bElectron\/\d/;

function desktopFromUserAgent(userAgent: string): { name: string; version: string | null } | null {
    if (!ELECTRON.test(userAgent)) return null;
    const version = userAgent.match(DESKTOP_APP)?.[1];
    return version ? { name: POLARIS_DESKTOP, version } : null;
}

/** What the Polaris phone app is called wherever a device list names it. */
export const POLARIS_MOBILE = "Polaris Mobile";

/**
 * The Polaris phone app's own claim: the system WebView's user-agent with
 * `PolarisMobile/<version>` appended (`mobile/android` AppAgent). Without it a
 * sign-in from the app reads as "Android WebView", which is the engine and not
 * anything its owner installed.
 */
const MOBILE_APP = /\bPolarisMobile\/(\d{1,4}(?:\.\d{1,4}){0,2})\b/;

function mobileFromUserAgent(userAgent: string): { name: string; version: string | null } | null {
    const version = userAgent.match(MOBILE_APP)?.[1];
    return version ? { name: POLARIS_MOBILE, version } : null;
}

/**
 * The Polaris app a user-agent belongs to - the desktop app or the phone app -
 * or null for a browser. For a client reading its own `navigator.userAgent`,
 * where the brand hints of an Electron window name Chrome.
 */
export function polarisAppName(userAgent: string): string | null {
    return (desktopFromUserAgent(userAgent) ?? mobileFromUserAgent(userAgent))?.name ?? null;
}

function browserFromUserAgent(userAgent: string): { name: string; version: string | null } {
    const app = desktopFromUserAgent(userAgent) ?? mobileFromUserAgent(userAgent);
    if (app) return app;
    for (const entry of BROWSERS) {
        if (!entry.test.test(userAgent)) continue;
        return { name: entry.name, version: userAgent.match(entry.version)?.[1] ?? null };
    }
    return { name: "Browser", version: null };
}

/**
 * The operating system a user-agent claims, and its version where it states one.
 *
 * Android and ChromeOS both say Linux, and an iPad says Mac, so the narrower
 * claims are read first. Apple writes its versions with underscores, so those
 * come back as the dots people read them in.
 *
 * Windows is the one that cannot be pinned down: 10 and 11 both report
 * `Windows NT 10.0`, deliberately, so the number is left off rather than
 * guessed. Telling them apart needs `sec-ch-ua-platform-version`, which is a
 * high-entropy hint a site has to ask for and this deployment does not.
 */
const OPERATING_SYSTEMS: readonly {
    readonly test: RegExp;
    readonly name: string;
    readonly version?: RegExp;
}[] = [
    { test: /Windows/, name: "Windows" },
    { test: /Android/, name: "Android", version: /Android (\d{1,3}(?:\.\d{1,3})?)/ },
    { test: /iPhone|iPad|iPod|iOS/, name: "iOS", version: /OS (\d{1,3}(?:[._]\d{1,3})?)/ },
    { test: /Mac OS X|Macintosh/, name: "macOS", version: /Mac OS X (\d{1,3}(?:[._]\d{1,3})?)/ },
    { test: /CrOS/, name: "ChromeOS", version: /CrOS \S+ (\d{1,5}(?:\.\d{1,5})?)/ },
    { test: /Linux/, name: "Linux" }
];

/**
 * The systems `sec-ch-ua-platform` can name, against the spelling the rest of
 * this module uses for them.
 *
 * A lookup rather than the header's own text, so one machine reads the same way
 * whichever half of the request described it - "Chrome OS" and ChromeOS are the
 * same laptop, and a list that spells it both ways is one nobody can group. The
 * header may also say "Unknown", and anything not named here - that included -
 * falls back to the user-agent rather than inventing a platform.
 *
 * A Map for the reason the brand lookup is one: the key is header text, and a
 * plain object would answer `constructor` with something off the prototype.
 */
const PLATFORM_HINTS = new Map([
    ["windows", "Windows"],
    ["macos", "macOS"],
    ["android", "Android"],
    ["ios", "iOS"],
    ["linux", "Linux"],
    ["chrome os", "ChromeOS"],
    ["chromium os", "ChromeOS"]
]);

/** The system a `sec-ch-ua-platform` value names, or null when it names none. */
function osFromHint(platform: string | null | undefined): string | null {
    if (!platform) return null;
    return PLATFORM_HINTS.get(platform.trim().replace(/^"|"$/g, "").toLowerCase()) ?? null;
}

function osFromUserAgent(userAgent: string): { name: string; version: string | null } {
    for (const entry of OPERATING_SYSTEMS) {
        if (!entry.test.test(userAgent)) continue;
        const version = entry.version ? (userAgent.match(entry.version)?.[1] ?? null) : null;
        return { name: entry.name, version: version?.replace(/_/g, ".") ?? null };
    }
    return { name: "Unknown OS", version: null };
}

/**
 * The browser and operating system a request described itself with.
 *
 * @param userAgent The `user-agent` header, as stored against the row.
 * @param brands The `sec-ch-ua` header, when one was recorded. It is what names
 *               a browser the user-agent hides.
 * @param platform The `sec-ch-ua-platform` header, when one was recorded. It is
 *                 what names the system a rewritten user-agent hides.
 */
export function describeClient(
    userAgent: string | null | undefined,
    brands?: string | null,
    platform?: string | null
): ClientReading {
    if (!userAgent) {
        return {
            browser: "Unknown browser",
            browserVersion: null,
            os: "Unknown OS",
            osVersion: null,
            label: "Unknown device",
            claimedBrowser: "Unknown browser",
            claimedOs: "Unknown OS"
        };
    }

    const claimed = browserFromUserAgent(userAgent);
    // The apps' hints name only the engine they embed (Chromium, Android
    // WebView), so their own token wins over them the way a rebadged browser's
    // hints win elsewhere.
    const hinted =
        claimed.name === POLARIS_DESKTOP || claimed.name === POLARIS_MOBILE ? null : brandFromHints(brands);
    // The hints name the browser; the user-agent is the fallback. A rebadged
    // Chromium sends both, and its own `Brave/` token does not exist - so where
    // the hints named it and gave no number, the user-agent's Chrome version is
    // the one it actually ships, which is the number worth showing.
    const browser = hinted?.name ?? claimed.name;
    const browserVersion = hinted?.version ?? claimed.version;

    const claimedOs = osFromUserAgent(userAgent);
    const hintedOs = osFromHint(platform);
    // The version only ever comes from the user-agent - no hint carries one
    // without being asked for - so it is kept only while the user-agent is
    // describing the same system the hint named. "Windows 18.5" would be the
    // reading that is wrong in a way neither half of it is.
    const os = hintedOs ?? claimedOs.name;
    const osVersion = hintedOs && hintedOs !== claimedOs.name ? null : claimedOs.version;

    return {
        browser,
        browserVersion,
        os,
        osVersion,
        label: `${browser} on ${os}`,
        claimedBrowser: claimed.name,
        claimedOs: claimedOs.name
    };
}

// ---------------------------------------------------------------------------
// Device type, brand and model - for analytics
// ---------------------------------------------------------------------------

export const CLIENT_DEVICE_TYPES = ["desktop", "mobile", "tablet", "tv", "console", "bot", "unknown"] as const;
export type ClientDeviceType = (typeof CLIENT_DEVICE_TYPES)[number];

/** Extra things a request or a tracker can say beyond the three the account
 *  lists use: the mobile hint, and what `getHighEntropyValues` returns. */
export interface ClientHints {
    /** `sec-ch-ua-mobile`: "?1" or "?0". */
    mobile?: string | null;
    /** The device model a client stated outright (`Sec-CH-UA-Model`). */
    model?: string | null;
    /** `sec-ch-ua-platform-version`, which tells Windows 11 from 10. */
    platformVersion?: string | null;
}

export interface ClientDetail extends ClientReading {
    deviceType: ClientDeviceType;
    deviceBrand: string | null;
    deviceModel: string | null;
}

const TV = /\b(?:smart-?tv|smarttv|hbbtv|googletv|bravia|tizen|web0s|webos|netcast|aftb|aftt|aftm|crkey|roku|appletv|viera)\b/i;
const CONSOLE = /\b(?:playstation|xbox|nintendo)/i;

/**
 * The same reading `describeClient` gives - the lists on the account and the
 * analytics breakdowns must name one browser one way - plus the device's type,
 * brand and model, and the long tail of browsers and systems the hand-written
 * tables above do not know, read from the vendored ua-parser/uap-core rules.
 *
 * The long tail only fills in what `describeClient` could not name; it never
 * overrides a reading it did make.
 */
export function describeClientDetailed(
    userAgent: string | null | undefined,
    brands?: string | null,
    platform?: string | null,
    hints: ClientHints = {}
): ClientDetail {
    const base = describeClient(userAgent, brands, platform);
    if (!userAgent) return { ...base, deviceType: "unknown", deviceBrand: null, deviceModel: null };

    const uap = readUap(userAgent);
    let { browser, browserVersion, os, osVersion } = base;
    if (browser === "Browser" && uap.browser) {
        browser = uap.browser;
        browserVersion = uap.browserVersion?.match(/^\d{1,4}/)?.[0] ?? null;
    }
    if (os === "Unknown OS" && uap.os) {
        os = uap.os;
        osVersion = uap.osVersion;
    }
    // Windows 11 is the only system whose version a hint tells apart.
    const major = Number(hints.platformVersion?.replace(/"/g, "").split(".")[0]);
    if (os === "Windows" && Number.isFinite(major) && major > 0) osVersion = major >= 13 ? "11" : "10";

    const spider = uap.deviceFamily === "Spider" || uap.brand === "Spider";
    const statedModel = hints.model?.replace(/"/g, "").trim() || null;
    const model = statedModel ?? (spider ? null : uap.model);
    let deviceType: ClientDeviceType;
    if (spider) deviceType = "bot";
    else if (CONSOLE.test(userAgent)) deviceType = "console";
    else if (TV.test(userAgent)) deviceType = "tv";
    else if (/iPad|Tablet|\bTab\b|Kindle|Silk\//i.test(userAgent) || /iPad|Tablet/i.test(model ?? "")) deviceType = "tablet";
    else if (os === "Android" && !/Mobile/i.test(userAgent) && hints.mobile !== "?1") deviceType = "tablet";
    else if (hints.mobile === "?1" || /Mobile|iPhone|iPod|Windows Phone/i.test(userAgent) || os === "iOS") deviceType = "mobile";
    else if (os === "Unknown OS" && browser === "Browser") deviceType = "unknown";
    else deviceType = "desktop";

    return {
        ...base,
        browser,
        browserVersion,
        os,
        osVersion,
        label: `${browser} on ${os}`,
        deviceType,
        deviceBrand: spider ? null : uap.brand,
        deviceModel: model
    };
}

/**
 * The same browser, however many times it has updated itself.
 *
 * A user-agent is not a device identifier, but it is the only thing a browser
 * offers, and the version numbers in it are the part that changes on their own.
 * Chrome writes a new one every few weeks without being asked; the machine, the
 * system, the architecture and every other token stay exactly as they were. So a
 * register that keys on the raw string sees a device it has never met each time
 * a browser updates - and whatever that register was protecting starts over on
 * somebody who changed nothing.
 *
 * Only the versions go. `Chrome/131.0.6778.86` and `Chrome/132.0.6834.83` come
 * back the same; `Windows NT 10.0`, `Win64; x64`, `Mobile`, a rebadged
 * Chromium's own token and everything else survive, because those are what still
 * tell one machine's browser from another's. It is not an identity - two people
 * running the same browser on the same kind of machine read the same - and
 * nothing that needs one should use it. What it is good for is the question "has
 * this account seen this browser before", where the alternative was answering no
 * every few weeks.
 */
export function deviceFingerprint(userAgent: string | null | undefined): string {
    if (!userAgent) return "";
    // Only a run of digits and dots directly after a slash, which is how every
    // product token in a user-agent writes its version and is not how anything
    // else in one is written.
    return userAgent.trim().replace(/\/[0-9][0-9.]*/g, "/x");
}

/** The one-line reading, for the lists that show a device as a single string. */
export function describeDevice(
    userAgent: string | null | undefined,
    brands?: string | null,
    platform?: string | null
): string {
    return describeClient(userAgent, brands, platform).label;
}

/**
 * The program family behind an API call, for a usage table: "curl", "Python
 * requests", "Chrome". A family and not the user-agent itself, so a version bump
 * does not split one caller into many rows and the stored value says nothing a
 * header did not already say in fewer words.
 *
 * Tools and libraries are read first - most of them write a single
 * `name/version` token - and only then the browsers, which every library that
 * imitates one also names. The order follows the HTTP-client tables of
 * ua-parser-js and Cloudflare's user-agent breakdown.
 */
const CLIENT_FAMILIES: readonly { readonly test: RegExp; readonly name: string }[] = [
    { test: /^curl\//i, name: "curl" },
    { test: /^Wget\//i, name: "Wget" },
    { test: /^HTTPie\//i, name: "HTTPie" },
    { test: /^PostmanRuntime\//i, name: "Postman" },
    { test: /^insomnia\//i, name: "Insomnia" },
    { test: /^Bruno\//i, name: "Bruno" },
    { test: /\bPowerShell\//i, name: "PowerShell" },
    { test: /^python-requests\//i, name: "Python requests" },
    { test: /^python-httpx\//i, name: "Python httpx" },
    { test: /^Python\/[\d.]+ aiohttp\//i, name: "Python aiohttp" },
    { test: /^Python-urllib\//i, name: "Python urllib" },
    { test: /^(?:Anthropic|OpenAI)\/(?:Python|JS)\b/i, name: "AI SDK" },
    { test: /^axios\//i, name: "axios" },
    { test: /^node-fetch\b/i, name: "node-fetch" },
    { test: /^got\b/i, name: "got" },
    { test: /^(?:undici|node)\b/i, name: "Node.js" },
    { test: /^Deno\//i, name: "Deno" },
    { test: /^Bun\//i, name: "Bun" },
    { test: /^Go-http-client\//i, name: "Go" },
    { test: /^okhttp\//i, name: "OkHttp" },
    { test: /^(?:Java|Apache-HttpClient)\//i, name: "Java" },
    { test: /^Ruby\b|^Faraday\b/i, name: "Ruby" },
    { test: /^reqwest\b|^hyper\//i, name: "Rust" },
    { test: /^Dart\//i, name: "Dart" },
    { test: /^GuzzleHttp\//i, name: "PHP Guzzle" },
    { test: /^libwww-perl\//i, name: "Perl" },
    { test: /^GitHub-Hookshot\//i, name: "GitHub" },
    { test: /\bclaude-code\//i, name: "Claude Code" },
    { test: /\bmcp-remote\b|\bModelContextProtocol\b/i, name: "MCP client" }
];

/** What `clientFamily` answers when the call sent no user-agent at all. */
export const NO_CLIENT = "";
/** What `clientFamily` answers for a user-agent it cannot place. */
export const OTHER_CLIENT = "(other)";

export function clientFamily(userAgent: string | null | undefined): string {
    const agent = userAgent?.trim();
    if (!agent) return NO_CLIENT;
    for (const entry of CLIENT_FAMILIES) if (entry.test.test(agent)) return entry.name;
    if (!/^Mozilla\//.test(agent)) return OTHER_CLIENT;
    const browser = browserFromUserAgent(agent).name;
    return browser === "Browser" ? OTHER_CLIENT : browser;
}

// ---------------------------------------------------------------------------
// Restricting a credential to particular clients
// ---------------------------------------------------------------------------

/**
 * Which clients an API key will answer to, alongside the addresses it will
 * answer from.
 *
 * An address says where a key is being used; the user-agent says what is using
 * it. A key minted for one deployment script has no business being replayed from
 * a browser, and one that only ever runs from CI can say so. Neither list is a
 * security boundary on its own - a header is written by whoever makes the request
 * - which is why this narrows a credential that is already proven rather than
 * standing in for proving one.
 */
export interface UserAgentRules {
    /** When non-empty, only a client matching one of these may use the key. */
    allowedUserAgents: string[];
    /** Always refused, even when they match the allow list. */
    deniedUserAgents: string[];
}

/** How long a pattern may be. Long enough for a full user-agent, short enough
 *  that a stored rule cannot be used to make matching expensive. */
export const USER_AGENT_PATTERN_MAX = 200;

/**
 * Whether a user-agent matches one pattern.
 *
 * One rule, so a person writing a list can predict it: the pattern is looked for
 * anywhere in the user-agent, ignoring case, and `*` inside it stands for any run
 * of characters. So `curl` matches `curl/8.4.0`, and `Chrome/1*.*` matches the
 * versions it looks like it should.
 */
export function userAgentMatches(userAgent: string, pattern: string): boolean {
    const trimmed = pattern.trim().slice(0, USER_AGENT_PATTERN_MAX);
    if (!trimmed) return false;
    // Split on the wildcard first, so every other character - spaces, dots and
    // slashes very much included - is matched literally.
    const expression = trimmed
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(expression, "i").test(userAgent);
}

/**
 * Whether a client may use a credential carrying these rules.
 *
 * Denial wins over permission, so a pattern added to keep something out keeps it
 * out however the allow list is later widened - the reverse would make the deny
 * list advisory. An empty allow list means "any client", which is the default a
 * key is created with; a request with no user-agent at all cannot match a
 * pattern, so a key that named the clients it expects refuses it.
 */
export function userAgentAllowed(
    rules: UserAgentRules,
    userAgent: string | null | undefined
): boolean {
    const client = userAgent ?? "";
    if (rules.deniedUserAgents.some((pattern) => userAgentMatches(client, pattern))) return false;
    if (rules.allowedUserAgents.length === 0) return true;
    return rules.allowedUserAgents.some((pattern) => userAgentMatches(client, pattern));
}

/**
 * Whether a system name is one that lives in a hand.
 *
 * The distinction the address binding is scoped by, and the only thing it turns
 * on: a phone changes address several times an hour walking between cell and
 * wifi, and a desk does not. Read from the system rather than from the
 * user-agent's "Mobile" token, which an iPad omits and a desktop browser in
 * device-emulation mode adds.
 *
 * ChromeOS is a laptop and Linux might be anything, so both count as neither -
 * which is to say, as a computer. An unknown system is a computer as well: a
 * scope that named phones must not quietly include everything it could not read.
 */
export function isHandheld(os: string): boolean {
    const name = os.trim().toLowerCase();
    return name === "android" || name === "ios";
}
