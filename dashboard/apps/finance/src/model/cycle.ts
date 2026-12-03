/**
 * Billing-cycle arithmetic on calendar days ("YYYY-MM-DD"), the one copy every
 * subscription, recurring pattern and forecast uses. A month step keeps the
 * day of the month the series started on and clamps it to the month's length
 * (Jan 31 -> Feb 28 -> Mar 31), so a series never drifts. Ported from the
 * source app's `lib/subscriptions/cycle.ts`. Pure and client-safe.
 */

export const CYCLES = ["daily", "weekly", "biweekly", "monthly", "bimonthly", "quarterly", "semiannual", "yearly"] as const;
export type Cycle = (typeof CYCLES)[number];

/** How many of each cycle fit in a month, as a fraction: a yearly price counts 1/12 per month. */
export const MONTHLY_FACTOR: Record<Cycle, [number, number]> = {
    daily: [365, 12],
    weekly: [52, 12],
    biweekly: [26, 12],
    monthly: [1, 1],
    bimonthly: [1, 2],
    quarterly: [1, 3],
    semiannual: [1, 6],
    yearly: [1, 12]
};

/** Nominal length in days, for comparing gaps between movements. */
export const CYCLE_DAYS: Record<Cycle, number> = { daily: 1, weekly: 7, biweekly: 14, monthly: 30.44, bimonthly: 60.88, quarterly: 91.31, semiannual: 182.62, yearly: 365.25 };

const MONTH_STEPS: Partial<Record<Cycle, number>> = { monthly: 1, bimonthly: 2, quarterly: 3, semiannual: 6, yearly: 12 };
const DAY_STEPS: Partial<Record<Cycle, number>> = { daily: 1, weekly: 7, biweekly: 14 };

const parts = (day: string) => day.split("-").map(Number) as [number, number, number];
const iso = (date: Date) => date.toISOString().slice(0, 10);
const daysIn = (year: number, monthIndex: number) => new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

export function addDays(day: string, days: number): string {
    const [y, m, d] = parts(day);
    return iso(new Date(Date.UTC(y, m - 1, d + days)));
}

/** `anchor` moved by `count` cycles (negative goes back), keeping the anchor's day of month. */
export function stepCycle(anchor: string, cycle: Cycle, count: number): string {
    const dayStep = DAY_STEPS[cycle];
    if (dayStep) return addDays(anchor, dayStep * count);
    const [y, m, d] = parts(anchor);
    const months = (MONTH_STEPS[cycle] ?? 1) * count;
    const target = new Date(Date.UTC(y, m - 1 + months, 1));
    const year = target.getUTCFullYear();
    const month = target.getUTCMonth();
    return iso(new Date(Date.UTC(year, month, Math.min(d, daysIn(year, month)))));
}

/** The first occurrence of the series on or after `today`. */
export function nextOccurrence(anchor: string, cycle: Cycle, today: string): string {
    if (anchor >= today) return anchor;
    // Jump close first so a daily series from years ago is not walked one day at a time.
    let count = Math.max(0, Math.floor((dayNumber(today) - dayNumber(anchor)) / CYCLE_DAYS[cycle]) - 1);
    let next = stepCycle(anchor, cycle, count);
    while (next < today && count < 100_000) next = stepCycle(anchor, cycle, ++count);
    return next;
}

/** Every occurrence of the series within [from, to], oldest first. */
export function occurrencesBetween(anchor: string, cycle: Cycle, from: string, to: string, limit = 1000): string[] {
    const out: string[] = [];
    let count = Math.floor((dayNumber(from) - dayNumber(anchor)) / CYCLE_DAYS[cycle]) - 1;
    for (let guard = 0; guard < limit * 3 && out.length < limit; guard++, count++) {
        const day = stepCycle(anchor, cycle, count);
        if (day > to) break;
        if (day >= from) out.push(day);
    }
    return out;
}

export function dayNumber(day: string): number {
    return Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}

/** A per-charge amount as its monthly equivalent, in whole cents. */
export function monthlyCents(perChargeCents: number, cycle: Cycle): number {
    const [times, months] = MONTHLY_FACTOR[cycle];
    return Math.round((perChargeCents * times) / months);
}
