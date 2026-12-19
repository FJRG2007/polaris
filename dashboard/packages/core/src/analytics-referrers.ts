/**
 * Which sites send visitors, and what kind of sender each one is.
 *
 * Hand-maintained and original: no list from another analytics product is copied
 * (Plausible's is AGPL, Matomo's is GPL). Hosts are matched whole - the host
 * itself, or a subdomain of it - never by substring, so `microsoft.com` is not
 * `t.co`. A few brands run on a different domain per country; those are matched
 * by the name before the country suffix.
 */

export const REFERRER_TYPES = ["search", "social", "video", "email", "ai", "shopping"] as const;
export type ReferrerType = (typeof REFERRER_TYPES)[number];

export interface KnownReferrer {
    readonly name: string;
    readonly type: ReferrerType;
}

const table = new Map<string, KnownReferrer>();

function add(type: ReferrerType, name: string, ...hosts: string[]): void {
    for (const host of hosts) table.set(host, { name, type });
}

// AI assistants come first in spirit: gemini.google.com must win over google.
add("ai", "ChatGPT", "chatgpt.com", "chat.openai.com", "openai.com");
add("ai", "Perplexity", "perplexity.ai");
add("ai", "Claude", "claude.ai");
add("ai", "Gemini", "gemini.google.com", "bard.google.com", "aistudio.google.com");
add("ai", "Copilot", "copilot.microsoft.com", "copilot.cloud.microsoft");
add("ai", "DeepSeek", "chat.deepseek.com", "deepseek.com");
add("ai", "Grok", "grok.com", "x.ai");
add("ai", "Meta AI", "meta.ai");
add("ai", "Le Chat", "chat.mistral.ai");
add("ai", "You.com", "you.com");
add("ai", "Phind", "phind.com");
add("ai", "Poe", "poe.com");
add("ai", "Kimi", "kimi.com", "kimi.ai");
add("ai", "Duck.ai", "duck.ai");

add("search", "Bing", "bing.com", "cn.bing.com");
add("search", "DuckDuckGo", "duckduckgo.com");
add("search", "Yahoo", "yahoo.com", "search.yahoo.com", "yahoo.co.jp", "search.yahoo.co.jp");
add("search", "Baidu", "baidu.com", "m.baidu.com");
add("search", "Ecosia", "ecosia.org");
add("search", "Brave Search", "search.brave.com");
add("search", "Startpage", "startpage.com");
add("search", "Qwant", "qwant.com");
add("search", "Naver", "naver.com", "search.naver.com");
add("search", "Daum", "daum.net");
add("search", "Seznam", "seznam.cz", "search.seznam.cz");
add("search", "Sogou", "sogou.com");
add("search", "360 Search", "so.com");
add("search", "Ask", "ask.com");
add("search", "AOL", "search.aol.com", "aol.com");
add("search", "Kagi", "kagi.com");
add("search", "Mojeek", "mojeek.com");
add("search", "Swisscows", "swisscows.com");
add("search", "MetaGer", "metager.org");
add("search", "Dogpile", "dogpile.com");
add("search", "Yandex", "yandex.ru", "ya.ru");

add("social", "Facebook", "facebook.com", "fb.com", "fb.me", "m.facebook.com", "l.facebook.com", "lm.facebook.com", "messenger.com");
add("social", "Instagram", "instagram.com", "l.instagram.com");
add("social", "X", "x.com", "twitter.com", "t.co");
add("social", "LinkedIn", "linkedin.com", "lnkd.in");
add("social", "Reddit", "reddit.com", "redd.it");
add("social", "Pinterest", "pinterest.com", "pin.it");
add("social", "Tumblr", "tumblr.com");
add("social", "Snapchat", "snapchat.com");
add("social", "Threads", "threads.net", "threads.com");
add("social", "Bluesky", "bsky.app");
add("social", "Mastodon", "mastodon.social", "mastodon.online", "fosstodon.org", "mstdn.social", "hachyderm.io", "infosec.exchange");
add("social", "Hacker News", "news.ycombinator.com");
add("social", "TikTok", "tiktok.com");
add("social", "VK", "vk.com", "vk.ru");
add("social", "OK", "ok.ru");
add("social", "Weibo", "weibo.com", "weibo.cn");
add("social", "Telegram", "t.me", "telegram.org", "web.telegram.org");
add("social", "WhatsApp", "whatsapp.com", "wa.me");
add("social", "Discord", "discord.com", "discord.gg", "discordapp.com");
add("social", "Slack", "slack.com");
add("social", "Quora", "quora.com");
add("social", "LINE", "line.me");
add("social", "Kakao", "kakao.com", "kakaotalk.com");
add("social", "Xing", "xing.com");
add("social", "Lemmy", "lemmy.world", "lemmy.ml");
add("social", "Flickr", "flickr.com");
add("social", "Meetup", "meetup.com");

add("video", "YouTube", "youtube.com", "youtu.be", "m.youtube.com");
add("video", "Vimeo", "vimeo.com");
add("video", "Twitch", "twitch.tv");
add("video", "Dailymotion", "dailymotion.com");
add("video", "Bilibili", "bilibili.com");
add("video", "Rumble", "rumble.com");

add("email", "Gmail", "mail.google.com");
add("email", "Outlook", "outlook.live.com", "outlook.office.com", "outlook.office365.com", "mail.live.com");
add("email", "Yahoo Mail", "mail.yahoo.com");
add("email", "AOL Mail", "mail.aol.com");
add("email", "Proton Mail", "mail.proton.me", "protonmail.com");
add("email", "Mail.ru", "mail.ru", "e.mail.ru");
add("email", "Yandex Mail", "mail.yandex.ru", "mail.yandex.com");
add("email", "GMX", "gmx.net", "gmx.com", "navigator.gmx.net");
add("email", "web.de", "web.de");
add("email", "Mailchimp", "mailchi.mp", "list-manage.com");
add("email", "Substack", "substack.com");

add("shopping", "Amazon", "amazon.com");
add("shopping", "eBay", "ebay.com");
add("shopping", "Etsy", "etsy.com");
add("shopping", "AliExpress", "aliexpress.com");

/** Brands that run on a different domain per country, by the name before it. */
const BY_ROOT = new Map<string, KnownReferrer>([
    ["google", { name: "Google", type: "search" }],
    ["yahoo", { name: "Yahoo", type: "search" }],
    ["yandex", { name: "Yandex", type: "search" }],
    ["pinterest", { name: "Pinterest", type: "social" }],
    ["amazon", { name: "Amazon", type: "shopping" }],
    ["ebay", { name: "eBay", type: "shopping" }]
]);

/** Second-level labels that sit under a country code (`co.uk`, `com.br`). */
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "or", "ne"]);

/** Where the label before the public suffix sits: `www.google.co.uk` is 1. */
function rootIndex(labels: readonly string[]): number {
    const last = labels[labels.length - 1];
    const second = labels[labels.length - 2];
    if (!last || !second) return -1;
    return last.length === 2 && SECOND_LEVEL.has(second) && labels.length >= 3 ? labels.length - 3 : labels.length - 2;
}

/** Prefixes a search or shop host may carry: `docs.google.com` is not a search. */
const FRONT = new Set(["www", "m", "search", "encrypted", "ipv4", "mobile"]);

/** Who a host is, when it is a sender this list knows; null otherwise. */
export function knownReferrer(host: string): KnownReferrer | null {
    const labels = host.toLowerCase().replace(/\.$/, "").split(".");
    // The host, then each parent of it: `l.facebook.com` finds `facebook.com`.
    for (let start = 0; start < labels.length - 1; start += 1) {
        const hit = table.get(labels.slice(start).join("."));
        if (hit) return hit;
    }
    const at = rootIndex(labels);
    if (at < 0 || at > 1 || (at === 1 && !FRONT.has(labels[0]!))) return null;
    return BY_ROOT.get(labels[at]!) ?? null;
}

/** A campaign's own `utm_source`, by the names people write for these senders. */
const SOURCE_ALIASES = new Map<string, KnownReferrer>();
for (const known of table.values()) SOURCE_ALIASES.set(known.name.toLowerCase(), known);
for (const [alias, name] of [
    ["fb", "Facebook"],
    ["ig", "Instagram"],
    ["tw", "X"],
    ["twitter", "X"],
    ["li", "LinkedIn"],
    ["yt", "YouTube"],
    ["bing", "Bing"],
    ["google", "Google"],
    ["gmail", "Gmail"],
    ["chatgpt", "ChatGPT"],
    ["openai", "ChatGPT"]
] as const) {
    const known = SOURCE_ALIASES.get(name.toLowerCase()) ?? BY_ROOT.get(name.toLowerCase());
    if (known) SOURCE_ALIASES.set(alias, known);
}
SOURCE_ALIASES.set("google", { name: "Google", type: "search" });

/** A `utm_source` value read as a sender: a name, an alias, or a host. */
export function referrerFromSource(source: string): KnownReferrer | null {
    const lower = source.trim().toLowerCase();
    if (!lower) return null;
    return SOURCE_ALIASES.get(lower) ?? (lower.includes(".") ? knownReferrer(lower) : null);
}
