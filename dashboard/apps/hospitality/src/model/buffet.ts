/**
 * Buffet libre and all-you-can-eat by rounds: a product sold per person, with
 * other prices for kids or seniors, an optional time limit, and the dishes the
 * table may order in rounds at no charge - each round limited per person, a
 * minimum wait between rounds and a maximum number of them - plus a charge
 * per piece left on the plate.
 *
 * On a check the buffet is one line per price (adults, kids...), quantity =
 * people, with the price chosen as its option: its other prices are a
 * required group the server builds from this config, so the money goes
 * through the same pricing as any line. It never goes to a station. A round
 * is lines of the dishes chosen, priced at nothing and tied to the buffet's
 * first line (`setOf`), numbered (`round`), each going to its own station.
 * Leftovers are a line of their own at `wasteCharge` per piece.
 *
 * Pure: the till's round picker and the server check a round with these.
 */

import { z } from "zod";
import type { ModifierChoiceGroup } from "./modifiers";

export const MAX_BUFFET_TIERS = 6;
const cents = z.number().int().min(0).max(1_000_000);

export const buffetSchema = z.object({
    /** What the product's own price is called on the till ("Adult"). */
    baseName: z.string().trim().min(1).max(40),
    /** Other prices per person: kids, seniors. */
    tiers: z.array(z.object({ id: z.string().min(1).max(40), name: z.string().trim().min(1).max(40), price: cents })).max(MAX_BUFFET_TIERS).default([]),
    /** Minutes the table has from the first line; 0: no limit. */
    minutes: z.number().int().min(0).max(600).default(0),
    /** Drinks come with it: the drink categories are in the rounds. Shown on the till and the guest menu. */
    drinksIncluded: z.boolean().default(false),
    /** What a round may take: whole categories and single products. Empty: a buffet with no rounds (self-service). */
    categoryIds: z.array(z.string().uuid()).max(100).default([]),
    productIds: z.array(z.string().uuid()).max(500).default([]),
    /** Dishes per person per round; 0: no limit. */
    perRound: z.number().int().min(0).max(50).default(0),
    /** Rounds per table; 0: no limit. */
    maxRounds: z.number().int().min(0).max(50).default(0),
    /** Minutes between rounds; 0: none. */
    roundGap: z.number().int().min(0).max(60).default(0),
    /** Charged per piece left over; 0: off. */
    wasteCharge: z.number().int().min(0).max(10_000).default(0)
}).refine((b) => new Set(b.tiers.map((t) => t.id)).size === b.tiers.length, { path: ["tiers"] });
export type Buffet = z.infer<typeof buffetSchema>;

/** A stored buffet, or null for any other product (or one that cannot be read). */
export function readBuffet(raw: unknown): Buffet | null {
    if (raw === null || raw === undefined) return null;
    const parsed = buffetSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** The id of the base price's option in the price group. */
export const BASE_TIER = "base";
export const TIER_GROUP = "buffet-tier";

/**
 * The buffet's prices as a required one-pick group: the base at no change and
 * each tier at what it differs from the base (a kid's price is cheaper). Null
 * when it has a single price.
 */
export function tierGroup(buffet: Buffet, basePrice: number): ModifierChoiceGroup | null {
    if (buffet.tiers.length === 0) return null;
    return {
        id: TIER_GROUP,
        name: buffet.baseName,
        min: 1,
        max: 1,
        options: [{ id: BASE_TIER, name: buffet.baseName, price: 0 }, ...buffet.tiers.map((t) => ({ id: t.id, name: t.name, price: t.price - basePrice }))]
    };
}

/** Whether a product may be ordered in a round. */
export function inRounds(buffet: Buffet, product: { readonly id: string; readonly categoryId: string }): boolean {
    return buffet.productIds.includes(product.id) || buffet.categoryIds.includes(product.categoryId);
}

/** Minutes left of the time limit at `now`; null when there is none. Never below 0. */
export function minutesLeft(buffet: Buffet, startedAt: number, now: number): number | null {
    if (buffet.minutes === 0) return null;
    return Math.max(0, Math.ceil((startedAt + buffet.minutes * 60_000 - now) / 60_000));
}

export interface RoundState {
    /** People on the buffet at the table (the quantity of its lines). */
    readonly people: number;
    readonly startedAt: number;
    /** Rounds already sent, and when the last one was. */
    readonly rounds: number;
    readonly lastRoundAt: number | null;
    readonly now: number;
}

export type RoundProblem = "time" | "rounds" | "wait" | "limit" | "item" | "empty";

export type RoundCheck = { readonly ok: true; readonly round: number } | { readonly ok: false; readonly problem: RoundProblem; readonly minutes?: number; readonly limit?: number };

/** Dishes one round may take in all: `perRound` per person, or no limit. */
export function roundLimit(buffet: Buffet, people: number): number | null {
    return buffet.perRound === 0 ? null : buffet.perRound * Math.max(1, people);
}

/** Whether a round of `items` may go now, and its number. */
export function checkRound(buffet: Buffet, state: RoundState, items: ReadonlyArray<{ readonly product: { readonly id: string; readonly categoryId: string }; readonly quantity: number }>): RoundCheck {
    const total = items.reduce((sum, i) => sum + i.quantity, 0);
    if (total <= 0) return { ok: false, problem: "empty" };
    if (items.some((i) => !inRounds(buffet, i.product))) return { ok: false, problem: "item" };
    const left = minutesLeft(buffet, state.startedAt, state.now);
    if (left === 0) return { ok: false, problem: "time" };
    if (buffet.maxRounds > 0 && state.rounds >= buffet.maxRounds) return { ok: false, problem: "rounds", limit: buffet.maxRounds };
    if (buffet.roundGap > 0 && state.lastRoundAt !== null) {
        const wait = Math.ceil((state.lastRoundAt + buffet.roundGap * 60_000 - state.now) / 60_000);
        if (wait > 0) return { ok: false, problem: "wait", minutes: wait };
    }
    const limit = roundLimit(buffet, state.people);
    if (limit !== null && total > limit) return { ok: false, problem: "limit", limit };
    return { ok: true, round: state.rounds + 1 };
}

/** The leftovers charge for `pieces`, in cents. */
export function wasteTotal(buffet: Buffet, pieces: number): number {
    return buffet.wasteCharge * Math.max(0, Math.trunc(pieces));
}
