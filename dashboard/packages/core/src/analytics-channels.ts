/**
 * The default channel grouping: where a visit came from, in the eleven buckets a
 * marketer expects (the same shape as Google Analytics 4's default grouping, so a
 * number here means what it means there).
 *
 * Pure: given what a visit carried - its referrer's host, the campaign tags and the
 * ad click ids on its landing address - say which channel it was.
 */

import { knownReferrer, referrerFromSource, type KnownReferrer, type ReferrerType } from "./analytics-referrers.js";

export const CHANNELS = [
    "direct",
    "organic-search",
    "paid-search",
    "organic-social",
    "paid-social",
    "email",
    "referral",
    "display",
    "affiliate",
    "organic-video",
    "paid-video",
    "ai-assistant",
    "paid-other",
    "other"
] as const;
export type Channel = (typeof CHANNELS)[number];

/**
 * Values stored before channels existed. They still read as rows in old totals, so
 * a label has to exist for them.
 */
export const LEGACY_CHANNELS = ["search", "social", "campaign"] as const;

/** What a click id on the landing address says about the visit. */
const CLICK_IDS: readonly (readonly [string, { source: string; medium: string; paid: boolean }])[] = [
    ["gclid", { source: "Google", medium: "cpc", paid: true }],
    ["gbraid", { source: "Google", medium: "cpc", paid: true }],
    ["wbraid", { source: "Google", medium: "cpc", paid: true }],
    ["msclkid", { source: "Bing", medium: "cpc", paid: true }],
    ["ttclid", { source: "TikTok", medium: "paid-social", paid: true }],
    ["twclid", { source: "X", medium: "paid-social", paid: true }],
    ["dclid", { source: "Google", medium: "display", paid: true }],
    // Facebook adds this to every outbound link, paid or not, so on its own it
    // says where the visit came from and nothing about whether it was bought.
    ["fbclid", { source: "Facebook", medium: "social", paid: false }]
];

/** The click id a landing query carries, by name. */
export function readClickId(params: URLSearchParams): { name: string; source: string; medium: string; paid: boolean } | null {
    for (const [name, meaning] of CLICK_IDS) if (params.get(name)) return { name, ...meaning };
    return null;
}

const PAID_MEDIUM = /^(?:.*cp.*|ppc|retargeting|paid.*|sem)$/i;
const DISPLAY_MEDIUM = /^(?:display|banner|expandable|interstitial|cpm)$/i;
const EMAIL_MEDIUM = /^(?:e-?mail|e_mail|e mail|newsletter)$/i;
const SOCIAL_MEDIUM = /^(?:social|social-network|social-media|sm|social network|social media)$/i;
const VIDEO_MEDIUM = /^(?:video)$/i;
const ORGANIC_MEDIUM = /^organic$/i;
const AFFILIATE_MEDIUM = /^affiliate$/i;
const REFERRAL_MEDIUM = /^(?:referral|app|link)$/i;

const PAID_BY_TYPE: Readonly<Partial<Record<ReferrerType, Channel>>> = {
    search: "paid-search",
    social: "paid-social",
    video: "paid-video"
};
const ORGANIC_BY_TYPE: Readonly<Record<ReferrerType, Channel>> = {
    search: "organic-search",
    social: "organic-social",
    video: "organic-video",
    email: "email",
    ai: "ai-assistant",
    shopping: "referral"
};

export interface ChannelInput {
    /** The referrer's host, already lower-cased and without `www.`, or null. */
    readonly referrerHost: string | null;
    readonly utmSource: string | null;
    readonly utmMedium: string | null;
    readonly clickId: { source: string; medium: string; paid: boolean } | null;
}

/** The channel a visit belongs to, and who the sender was. */
export function classifyChannel(input: ChannelInput): { channel: Channel; sender: KnownReferrer | null } {
    const medium = input.utmMedium?.trim() ?? "";
    const fromHost = input.referrerHost ? knownReferrer(input.referrerHost) : null;
    const fromTag = input.utmSource ? referrerFromSource(input.utmSource) : null;
    const sender = fromTag ?? fromHost;
    const tagged = Boolean(input.utmSource || medium);

    // A tag the page's owner wrote beats a click id, and both beat the referrer.
    if (medium) {
        if (PAID_MEDIUM.test(medium)) return { channel: (sender && PAID_BY_TYPE[sender.type]) || "paid-other", sender };
        if (DISPLAY_MEDIUM.test(medium)) return { channel: "display", sender };
        if (EMAIL_MEDIUM.test(medium)) return { channel: "email", sender };
        if (AFFILIATE_MEDIUM.test(medium)) return { channel: "affiliate", sender };
        if (SOCIAL_MEDIUM.test(medium)) return { channel: "organic-social", sender };
        if (VIDEO_MEDIUM.test(medium)) return { channel: "organic-video", sender };
        if (ORGANIC_MEDIUM.test(medium) && sender) return { channel: ORGANIC_BY_TYPE[sender.type], sender };
        if (ORGANIC_MEDIUM.test(medium)) return { channel: "organic-search", sender };
        if (REFERRAL_MEDIUM.test(medium)) return { channel: sender ? ORGANIC_BY_TYPE[sender.type] : "referral", sender };
    }
    if (input.clickId && !tagged) {
        const known = referrerFromSource(input.clickId.source);
        if (input.clickId.paid) {
            const channel = input.clickId.medium === "display" ? "display" : (known && PAID_BY_TYPE[known.type]) || "paid-other";
            return { channel, sender: known };
        }
        return { channel: known ? ORGANIC_BY_TYPE[known.type] : "referral", sender: known };
    }
    if (tagged) {
        // Tagged with a source and no recognizable medium: the sender decides.
        if (sender) return { channel: ORGANIC_BY_TYPE[sender.type], sender };
        return { channel: "other", sender: null };
    }
    if (fromHost) return { channel: ORGANIC_BY_TYPE[fromHost.type], sender: fromHost };
    return { channel: input.referrerHost ? "referral" : "direct", sender: null };
}
