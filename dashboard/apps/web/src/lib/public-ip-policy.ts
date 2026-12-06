/**
 * Who the server's bare public address answers to, as an administrator sets it
 * in Admin > Domains. Pure - schemas and the parse of what is stored - so the
 * card validates against the same rules the server saves with.
 *
 * Three modes:
 *
 * - `link` (the default, and what every install had before this existed): only a
 *   browser or app holding an access credential - from the setup link or from an
 *   access link an administrator created - gets past the address.
 * - `open`: anyone reaching the address sees the sign-in, which keeps its own
 *   rate limits and second factor.
 * - `rules`: the address answers to the clients the rules allow. The rules are
 *   the ones shared links and drop points carry (addresses and ranges, countries,
 *   continents) plus the client patterns API keys carry (user-agent, which is
 *   also where the operating system is named); an access credential still
 *   passes, whatever the rules say.
 */

import { z } from "zod";
import { accessRulesSchema, userAgentRulesSchema } from "@polaris/core";

export const PUBLIC_IP_MODES = ["link", "open", "rules"] as const;
export type PublicIpMode = (typeof PUBLIC_IP_MODES)[number];

/** The rules of the `rules` mode: an address allowlist and client patterns. */
export const publicIpRulesSchema = z.object({
    allowedCidrs: accessRulesSchema.shape.allowedCidrs,
    allowedCountries: accessRulesSchema.shape.allowedCountries,
    allowedContinents: accessRulesSchema.shape.allowedContinents,
    allowedUserAgents: userAgentRulesSchema.shape.allowedUserAgents,
    deniedUserAgents: userAgentRulesSchema.shape.deniedUserAgents
});

export type PublicIpRules = z.output<typeof publicIpRulesSchema>;

export const EMPTY_PUBLIC_IP_RULES: PublicIpRules = {
    allowedCidrs: [],
    allowedCountries: [],
    allowedContinents: [],
    allowedUserAgents: [],
    deniedUserAgents: []
};

/** Whether rules name at least one client they let in. A deny list alone would
 *  let in everybody it does not name, which is the open mode by another name. */
export function rulesAllowSomeone(rules: PublicIpRules): boolean {
    return (
        rules.allowedCidrs.length > 0 ||
        rules.allowedCountries.length > 0 ||
        rules.allowedContinents.length > 0 ||
        rules.allowedUserAgents.length > 0
    );
}

export const publicIpPolicySchema = z
    .object({
        mode: z.enum(PUBLIC_IP_MODES),
        rules: publicIpRulesSchema.default(EMPTY_PUBLIC_IP_RULES)
    })
    .superRefine((policy, ctx) => {
        if (policy.mode === "rules" && !rulesAllowSomeone(policy.rules)) {
            ctx.addIssue({ code: "custom", path: ["rules"], message: "Add at least one rule that lets someone in" });
        }
    });

export type PublicIpPolicy = z.output<typeof publicIpPolicySchema>;

/** What an install that never chose has: today's behaviour. */
export const DEFAULT_PUBLIC_IP_POLICY: PublicIpPolicy = { mode: "link", rules: EMPTY_PUBLIC_IP_RULES };

/**
 * The stored policy, or the default when there is none or it no longer parses.
 * A corrupt value falls back to the narrowest mode, never to an open one.
 */
export function readPublicIpPolicy(raw: string | null | undefined): PublicIpPolicy {
    if (!raw) return DEFAULT_PUBLIC_IP_POLICY;
    try {
        const parsed = publicIpPolicySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : DEFAULT_PUBLIC_IP_POLICY;
    } catch {
        return DEFAULT_PUBLIC_IP_POLICY;
    }
}

/** How long a new access link can be opened for, in hours. */
export const ACCESS_LINK_LIFETIMES = [1, 24, 168, 720] as const;

export const createAccessLinkSchema = z.object({
    label: z.string().trim().max(60).default(""),
    hours: z.union([z.literal(1), z.literal(24), z.literal(168), z.literal(720)])
});

/** One access link as it is kept: never the token, which is only shown once. */
export const storedAccessLinkSchema = z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{8,32}$/),
    label: z.string().max(60),
    createdAt: z.number().int(),
    expiresAt: z.number().int(),
    revokedAt: z.number().int().nullable(),
    createdBy: z.string().max(100)
});

export type StoredAccessLink = z.output<typeof storedAccessLinkSchema>;

/** The most links kept; past it the oldest revoked or expired ones go first. */
export const ACCESS_LINKS_MAX = 100;

/** The stored list, skipping any entry that no longer parses. */
export function readAccessLinks(raw: string | null | undefined): StoredAccessLink[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.flatMap((entry) => {
            const link = storedAccessLinkSchema.safeParse(entry);
            return link.success ? [link.data] : [];
        });
    } catch {
        return [];
    }
}

/**
 * The list with `link` added, trimmed to {@link ACCESS_LINKS_MAX}: revoked and
 * expired links leave before live ones, oldest first. A link that leaves the list
 * reads as revoked, so trimming a live one would shut its devices out - which is
 * why it only happens once a hundred live links exist.
 */
export function withAccessLink(links: readonly StoredAccessLink[], link: StoredAccessLink, now = Date.now()): StoredAccessLink[] {
    const next = [...links, link];
    const spent = (entry: StoredAccessLink) => entry.revokedAt !== null || entry.expiresAt <= now;
    while (next.length > ACCESS_LINKS_MAX) {
        const index = next.findIndex(spent);
        next.splice(index >= 0 ? index : 0, 1);
    }
    return next;
}

/**
 * Whether a credential an access link handed out still stands: the link is on
 * the list and was not revoked. Its own expiry only ends when it can be opened,
 * not the devices already let in.
 */
export function accessLinkLive(links: readonly StoredAccessLink[], id: string): boolean {
    const link = links.find((entry) => entry.id === id);
    return Boolean(link && link.revokedAt === null);
}
