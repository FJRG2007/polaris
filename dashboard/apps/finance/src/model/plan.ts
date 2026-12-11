/**
 * Planning arithmetic in cents: a loan's amortization (French method, a fixed
 * payment), how far a savings goal is and what it needs a month, a budget's
 * use, and the forecast of a balance day by day from what is scheduled.
 * Ported in spirit from the source app's `lib/loans/amortization`,
 * `lib/forecast.ts` and `lib/balance/scheduled-flows.ts`. Pure and
 * client-safe.
 */

import { addDays, dayNumber, stepCycle } from "./cycle";

export interface Amortization {
    /** Months until it is paid off; null when the payment never covers the interest. */
    readonly months: number | null;
    readonly totalInterestCents: number;
    readonly payoffDate: string | null;
}

/**
 * What is left of a loan at `annualRateBps` (basis points) paid `paymentCents`
 * a month, from `from`. Interest is charged monthly on the balance.
 */
export function amortize(balanceCents: number, annualRateBps: number, paymentCents: number, from: string): Amortization {
    if (balanceCents <= 0) return { months: 0, totalInterestCents: 0, payoffDate: from };
    const monthly = annualRateBps / 10_000 / 12;
    let balance = balanceCents;
    let interest = 0;
    let months = 0;
    while (balance > 0 && months < 1200) {
        const charge = Math.round(balance * monthly);
        if (paymentCents <= charge) return { months: null, totalInterestCents: 0, payoffDate: null };
        interest += charge;
        balance = balance + charge - paymentCents;
        months++;
    }
    if (balance > 0) return { months: null, totalInterestCents: 0, payoffDate: null };
    return { months, totalInterestCents: interest, payoffDate: stepCycle(from, "monthly", months) };
}

/** The fixed monthly payment that clears `principalCents` in `months` at `annualRateBps`. */
export function monthlyPayment(principalCents: number, annualRateBps: number, months: number): number {
    if (months <= 0) return principalCents;
    const rate = annualRateBps / 10_000 / 12;
    if (rate === 0) return Math.ceil(principalCents / months);
    return Math.ceil((principalCents * rate) / (1 - (1 + rate) ** -months));
}

export interface GoalProgress {
    readonly percent: number;
    readonly remainingCents: number;
    /** What it needs each month to arrive by its date; null without a date or once reached. */
    readonly monthlyNeededCents: number | null;
    readonly late: boolean;
}

export function goalProgress(targetCents: number, savedCents: number, deadline: string | null, today: string): GoalProgress {
    const remaining = Math.max(0, targetCents - savedCents);
    const percent = targetCents > 0 ? Math.min(100, Math.floor((savedCents / targetCents) * 100)) : 100;
    if (!deadline || remaining === 0) return { percent, remainingCents: remaining, monthlyNeededCents: null, late: false };
    const months = Math.max(0, (dayNumber(deadline) - dayNumber(today)) / 30.44);
    return { percent, remainingCents: remaining, monthlyNeededCents: months < 1 ? remaining : Math.ceil(remaining / months), late: deadline < today };
}

export function budgetUse(limitCents: number, spentCents: number): { percent: number; leftCents: number; status: "ok" | "near" | "over" } {
    const percent = limitCents > 0 ? Math.round((spentCents / limitCents) * 100) : spentCents > 0 ? 100 : 0;
    return { percent, leftCents: limitCents - spentCents, status: percent > 100 ? "over" : percent >= 80 ? "near" : "ok" };
}

export interface ScheduledFlow {
    readonly date: string;
    /** Signed: money out is negative. */
    readonly cents: number;
    readonly label: string;
    /** For a confirmed recurring movement: its pattern and the day it was scheduled for, so one occurrence can be skipped, moved or changed. */
    readonly patternId?: string;
    readonly scheduled?: string;
    readonly exception?: "skip" | "move" | "amount" | null;
    /** Where it comes from, for the calendar feed's stable ids. */
    readonly sourceId?: string;
}

export interface ForecastDay {
    readonly date: string;
    readonly balanceCents: number;
}

export interface Forecast {
    readonly days: readonly ForecastDay[];
    readonly lowest: ForecastDay;
    readonly end: ForecastDay;
}

/** The balance each day from `today` for `horizon` days, starting at `startCents` and moving with each flow on its day. */
export function forecastBalance(startCents: number, flows: readonly ScheduledFlow[], today: string, horizon: number): Forecast {
    const byDay = new Map<string, number>();
    for (const flow of flows) if (flow.date >= today) byDay.set(flow.date, (byDay.get(flow.date) ?? 0) + flow.cents);
    const days: ForecastDay[] = [];
    let balance = startCents;
    for (let offset = 0; offset <= horizon; offset++) {
        const date = addDays(today, offset);
        balance += byDay.get(date) ?? 0;
        days.push({ date, balanceCents: balance });
    }
    const lowest = days.reduce((low, one) => (one.balanceCents < low.balanceCents ? one : low), days[0]!);
    return { days, lowest, end: days.at(-1)! };
}

/** The last day of `today`'s month. */
export function monthEnd(today: string): string {
    const [y, m] = today.split("-").map(Number) as [number, number];
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
