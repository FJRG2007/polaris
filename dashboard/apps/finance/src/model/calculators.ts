/**
 * The calculators: what savings grow to, how long a target takes, and what a
 * loan costs. Money in cents, rates in basis points a year, compounded
 * monthly. Ported from the source app's `lib/calculators`. Client-safe.
 */

import { monthlyPayment } from "./plan";

/** A hundred years: past it nothing is worth calculating. */
export const MAX_MONTHS = 1200;

export interface GrowthResult {
    readonly finalCents: number;
    readonly contributedCents: number;
    readonly interestCents: number;
}

/** `startCents` plus `monthlyCents` at the end of every month for `months`, at `annualRateBps`. */
export function savingsGrowth(startCents: number, monthlyCents: number, annualRateBps: number, months: number): GrowthResult {
    const rate = annualRateBps / 10_000 / 12;
    const span = Math.min(MAX_MONTHS, Math.max(0, Math.floor(months)));
    let balance = startCents;
    for (let month = 0; month < span; month++) balance = balance * (1 + rate) + monthlyCents;
    const contributed = startCents + monthlyCents * span;
    const finalCents = Math.round(balance);
    return { finalCents, contributedCents: contributed, interestCents: finalCents - contributed };
}

/** Months until `targetCents` is reached saving `monthlyCents` a month; null when it never is within 100 years. */
export function monthsToTarget(startCents: number, monthlyCents: number, annualRateBps: number, targetCents: number): number | null {
    if (startCents >= targetCents) return 0;
    const rate = annualRateBps / 10_000 / 12;
    let balance = startCents;
    for (let month = 1; month <= MAX_MONTHS; month++) {
        balance = balance * (1 + rate) + monthlyCents;
        if (balance >= targetCents) return month;
    }
    return null;
}

export interface LoanResult {
    readonly paymentCents: number;
    readonly totalCents: number;
    readonly interestCents: number;
}

/** A loan of `principalCents` over `months` at `annualRateBps`: the monthly payment and what it costs in all. */
export function loanCost(principalCents: number, annualRateBps: number, months: number): LoanResult | null {
    const span = Math.floor(months);
    if (principalCents <= 0 || span < 1 || span > MAX_MONTHS) return null;
    const paymentCents = monthlyPayment(principalCents, annualRateBps, span);
    const totalCents = paymentCents * span;
    return { paymentCents, totalCents, interestCents: Math.max(0, totalCents - principalCents) };
}
