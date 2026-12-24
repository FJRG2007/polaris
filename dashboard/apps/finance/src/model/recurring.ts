/**
 * Recurring movements found in the books: the same concept (by its identity
 * key, so "NETFLIX.COM 8812" and "NETFLIX.COM 9921" are one), the same type
 * and currency, at least three times, at a steady interval that is one of the
 * billing cycles, for a steady amount. Each finding carries a confidence from
 * how regular the gaps and the amounts were; a finding is a suggestion until
 * the person confirms it or turns it into a subscription. Transfers between
 * one's own accounts and refunded movements are never a pattern. Pure and
 * client-safe.
 */

import { conceptIdentityKey } from "./concept";
import { CYCLES, CYCLE_DAYS, dayNumber, stepCycle, type Cycle } from "./cycle";

export interface RecurringLeg {
    readonly date: string;
    readonly type: "income" | "expense" | "transfer";
    readonly amountCents: number;
    readonly currency: string;
    readonly concept: string;
    readonly refunded?: boolean;
}

export interface RecurringFinding {
    readonly conceptKey: string;
    /** The latest wording, for the screen. */
    readonly concept: string;
    readonly type: "income" | "expense";
    readonly currency: string;
    readonly cycle: Cycle;
    readonly averageCents: number;
    readonly occurrences: number;
    readonly lastDate: string;
    readonly nextExpected: string;
    /** 0..1. */
    readonly confidence: number;
    /** The day-of-month window it has landed in, for monthly-or-longer cycles. */
    readonly dayStart: number | null;
    readonly dayEnd: number | null;
}

export const MIN_OCCURRENCES = 3;

const median = (values: readonly number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The cycle whose length is closest to `gap` days, within a tolerance that grows with the cycle. */
export function cycleForGap(gap: number): Cycle | null {
    let best: Cycle | null = null;
    let bestError = Infinity;
    for (const cycle of CYCLES) {
        if (cycle === "daily") continue;
        const length = CYCLE_DAYS[cycle];
        const error = Math.abs(gap - length) / length;
        if (error < bestError) {
            best = cycle;
            bestError = error;
        }
    }
    return best && bestError <= (best === "weekly" ? 0.15 : 0.2) ? best : null;
}

function spread(values: readonly number[]): number {
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    if (mean === 0) return 0;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
    return Math.sqrt(variance) / mean;
}

export function detectRecurring(legs: readonly RecurringLeg[], today: string): RecurringFinding[] {
    const groups = new Map<string, RecurringLeg[]>();
    for (const leg of legs) {
        if (leg.type === "transfer" || leg.refunded || leg.amountCents <= 0) continue;
        const key = conceptIdentityKey(leg.concept);
        if (key.length < 3) continue;
        const group = `${leg.type}|${leg.currency}|${key}`;
        groups.set(group, [...(groups.get(group) ?? []), leg]);
    }
    const findings: RecurringFinding[] = [];
    for (const [group, members] of groups) {
        // One per day: two charges the same day are one occurrence (a split payment), not a cycle.
        const byDay = new Map<string, RecurringLeg>();
        for (const leg of members) byDay.set(leg.date, byDay.has(leg.date) ? { ...leg, amountCents: byDay.get(leg.date)!.amountCents + leg.amountCents } : leg);
        const series = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
        if (series.length < MIN_OCCURRENCES) continue;
        const gaps = series.slice(1).map((leg, index) => dayNumber(leg.date) - dayNumber(series[index]!.date));
        const cycle = cycleForGap(median(gaps));
        if (!cycle) continue;
        const gapSpread = spread(gaps);
        const amounts = series.map((leg) => leg.amountCents);
        const amountSpread = spread(amounts);
        if (gapSpread > 0.35 || amountSpread > 0.35) continue;
        const last = series.at(-1)!;
        // A series that stopped (more than two cycles since the last one) is history, not a pattern.
        if (dayNumber(today) - dayNumber(last.date) > CYCLE_DAYS[cycle] * 2 + 5) continue;
        const recent = amounts.slice(-6);
        const confidence = Math.max(0, Math.min(1, 1 - gapSpread - amountSpread * 0.5 + Math.min(series.length - MIN_OCCURRENCES, 6) * 0.03 - 0.1));
        let next = stepCycle(last.date, cycle, 1);
        for (let guard = 0; next < today && guard < 100; guard++) next = stepCycle(next, cycle, 1);
        const monthly = CYCLE_DAYS[cycle] >= 28;
        const days = series.map((leg) => Number(leg.date.slice(8, 10)));
        const [type, currency, ...key] = group.split("|") as ["income" | "expense", string, ...string[]];
        const conceptKey = key.join("|");
        findings.push({
            conceptKey,
            concept: last.concept,
            type,
            currency,
            cycle,
            averageCents: Math.round(recent.reduce((sum, value) => sum + value, 0) / recent.length),
            occurrences: series.length,
            lastDate: last.date,
            nextExpected: next,
            confidence: Math.round(confidence * 100) / 100,
            dayStart: monthly ? Math.min(...days) : null,
            dayEnd: monthly ? Math.max(...days) : null
        });
    }
    return findings.sort((a, b) => b.confidence - a.confidence || a.concept.localeCompare(b.concept));
}
