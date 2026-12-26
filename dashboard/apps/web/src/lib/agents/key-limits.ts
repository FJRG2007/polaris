/**
 * The allowance a person sets on one provider key, and the state the router
 * keeps about it. A free tier is a per-key allowance - so many requests a
 * minute, so many tokens a day - and a key that has spent it is stepped over
 * for the next one rather than asked until the provider refuses.
 *
 * Every limit is optional; an empty object is "no limit of my own", and the
 * provider's own refusals still cool the key down (`key-health.ts`).
 *
 * Client-safe.
 */

import { z } from "zod";

const count = (most: number) => z.number().int().min(1).max(most).nullable().default(null);

export const keyLimitsSchema = z
    .object({
        /** Calls started in any rolling minute. */
        requestsPerMinute: count(100_000),
        /** Input plus output tokens in any rolling minute. */
        tokensPerMinute: count(1_000_000_000),
        /** Calls in flight at once. */
        concurrency: count(1_000),
        /** Calls per UTC day. */
        requestsPerDay: count(10_000_000),
        /** Input plus output tokens per UTC day. */
        tokensPerDay: count(1_000_000_000_000),
        /** Calls per UTC calendar month. */
        requestsPerMonth: count(1_000_000_000),
        /** Input plus output tokens per UTC calendar month. */
        tokensPerMonth: count(1_000_000_000_000)
    })
    .strict();
export type KeyLimits = z.infer<typeof keyLimitsSchema>;

export const KEY_LIMIT_FIELDS = [
    "requestsPerMinute",
    "tokensPerMinute",
    "concurrency",
    "requestsPerDay",
    "tokensPerDay",
    "requestsPerMonth",
    "tokensPerMonth"
] as const satisfies readonly (keyof KeyLimits)[];

/** The limits added with the gateway's key screens, labeled from Polar's
 *  `gatewayKeys` words rather than the original five's. */
export const GATEWAY_LIMIT_FIELDS: ReadonlySet<(typeof KEY_LIMIT_FIELDS)[number]> = new Set([
    "tokensPerMinute",
    "requestsPerMonth"
]);

/** The limits a day or month period carries, which budget alerts watch. */
export const DAY_LIMIT_FIELDS = ["requestsPerDay", "tokensPerDay"] as const;
export const MONTH_LIMIT_FIELDS = ["requestsPerMonth", "tokensPerMonth"] as const;

export const NO_KEY_LIMITS: KeyLimits = keyLimitsSchema.parse({});

/** A stored value read whole: anything unreadable is no limit. Pure. */
export function keyLimitsOf(value: unknown): KeyLimits {
    let source = value;
    if (typeof value === "string") {
        try {
            source = JSON.parse(value);
        } catch {
            return NO_KEY_LIMITS;
        }
    }
    const parsed = keyLimitsSchema.safeParse(source ?? {});
    return parsed.success ? parsed.data : NO_KEY_LIMITS;
}

/** Whether any limit is set. Pure. */
export function hasKeyLimits(limits: KeyLimits): boolean {
    return KEY_LIMIT_FIELDS.some((field) => limits[field] !== null && limits[field] !== undefined);
}

/** Why the router is stepping over a key right now. */
export const KEY_STATES = [
    "ready",
    "cooling",
    "refused",
    "no_credit",
    "out_of_credits",
    "limit_day",
    "limit_month"
] as const;
export type KeyState = (typeof KEY_STATES)[number];

/** What the periodic health probe last learned about a key. "unknown" is a
 *  key never probed or one whose provider could not be asked, and the router
 *  treats it as ready: only a confirmed refusal is a refusal. */
/** "limited": the account answered but cannot serve now (no credit, rate).
 *  "unsupported": there is no way to ask it, so it is not checked. */
export const PROBE_STATES = ["unknown", "ready", "refused", "limited", "unsupported"] as const;
export type ProbeState = (typeof PROBE_STATES)[number];

/** A provider's own word on what is left on a key, where it has one
 *  (OpenRouter's key endpoint, SiliconFlow's user info). */
export interface KeyQuota {
    /** What is left, in `unit`; null when the provider set no limit. */
    remaining: number | null;
    /** The whole allowance, in `unit`; null when unlimited. */
    limit: number | null;
    unit: "usd" | "cny" | "credits";
}

export interface KeyProbeView {
    state: ProbeState;
    /** When it was last asked, ISO. */
    at: string | null;
    quota: KeyQuota | null;
}

/** What a key screen shows about one key. */
export interface KeyHealthView {
    state: KeyState;
    /** When the router asks it again, for a cooling key. */
    until: string | null;
    /** The refusal that cooled it, as a failure kind. */
    reason: string | null;
    requestsToday: number;
    tokensToday: number;
    tokensThisMonth: number;
    /** Absent where the spend was read before calls a month were counted. */
    requestsThisMonth?: number;
    /** The health probe's last word, when the key has been probed. */
    probe?: KeyProbeView;
}
