/**
 * What a subscription really costs the person paying it. Its price is what the
 * service charges; the effective cost follows the arrangement open today: a
 * free trial, a pause or a cancellation cost nothing, a reduced price replaces
 * the price, and a shared one costs only the part not covered by whoever
 * shares it. Every total, forecast and health figure uses the effective cost,
 * so a Netflix paid entirely by somebody else counts as zero. Savings are
 * what the arrangements saved against the price, period by period, since the
 * subscription started. Ported from the source app's
 * `lib/subscriptions/effective.ts` and `savings.ts`, in cents. Pure and
 * client-safe.
 */

import { monthlyCents, stepCycle, type Cycle } from "./cycle";

export const SUBSCRIPTION_STATES = ["normal", "free_trial", "reduced_price", "shared", "paused", "cancelled"] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export interface ArrangementLike {
    /** "YYYY-MM-DD", inclusive. */
    readonly fromDate: string;
    /** Exclusive; null for the one open now. */
    readonly toDate: string | null;
    readonly state: SubscriptionState;
    readonly actualPriceCents: number | null;
    /** The share somebody else pays, 0..100. */
    readonly sharedPercent: number | null;
}

/** What one charge costs under a state. */
export function paidForState(state: SubscriptionState, priceCents: number, sharedPercent: number | null, actualPriceCents: number | null): number {
    switch (state) {
        case "free_trial":
        case "paused":
        case "cancelled":
            return 0;
        case "shared":
            return Math.round((priceCents * (100 - Math.min(100, Math.max(0, sharedPercent ?? 0)))) / 100);
        case "reduced_price":
            return actualPriceCents ?? priceCents;
        default:
            return priceCents;
    }
}

/** The arrangement in force on `day`: the latest one that started by then and has not ended. */
export function arrangementOn<T extends ArrangementLike>(arrangements: readonly T[], day: string): T | null {
    let chosen: T | null = null;
    for (const one of arrangements) if (one.fromDate <= day && (!one.toDate || day < one.toDate) && (!chosen || one.fromDate >= chosen.fromDate)) chosen = one;
    return chosen;
}

export function effectivePerCharge(priceCents: number, arrangements: readonly ArrangementLike[], today: string): number {
    const open = arrangementOn(arrangements, today);
    return open ? paidForState(open.state, priceCents, open.sharedPercent, open.actualPriceCents) : priceCents;
}

export function effectiveMonthly(priceCents: number, cycle: Cycle, arrangements: readonly ArrangementLike[], today: string): number {
    return monthlyCents(effectivePerCharge(priceCents, arrangements, today), cycle);
}

/** Whether it still charges anybody: not paused or cancelled today, and not past its end. */
export function isRunning(state: SubscriptionState, endDate: string | null, today: string): boolean {
    return state !== "paused" && state !== "cancelled" && (!endDate || endDate >= today);
}

export interface SavingsResult {
    readonly periods: number;
    readonly nominalCents: number;
    readonly paidCents: number;
    readonly savedCents: number;
}

/** Each billing period from `startDate` up to `today`: the price against what the arrangement of that day cost. */
export function computeSavings(input: { startDate: string; today: string; cycle: Cycle; priceCents: number; arrangements: readonly ArrangementLike[] }): SavingsResult {
    let nominal = 0;
    let paid = 0;
    let periods = 0;
    for (let index = 0; periods < 5000; index++) {
        const day = stepCycle(input.startDate, input.cycle, index);
        if (day > input.today) break;
        const open = arrangementOn(input.arrangements, day);
        nominal += input.priceCents;
        paid += open ? paidForState(open.state, input.priceCents, open.sharedPercent, open.actualPriceCents) : input.priceCents;
        periods++;
    }
    return { periods, nominalCents: nominal, paidCents: paid, savedCents: nominal - paid };
}
