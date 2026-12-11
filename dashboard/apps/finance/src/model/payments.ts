/**
 * Money that is still to move: pending payments paid in parts, groups of them
 * projected month by month, installment plans and what a provider still
 * lends. Also the balance a statement closed on, a split's parts, the
 * weekend rule of a recurring schedule, recurring patterns that describe the
 * same movement twice, and the movement that looks like a wish's purchase.
 * Pure and client-safe; money is integer cents.
 */

import { addDays, stepCycle, type Cycle } from "./cycle";
import { amountScore, nameTokens, textMatchesTokens } from "./matching";
import { conceptIdentityKey, conceptsDescribeSameMovement } from "./concept";

// Pending payments ---------------------------------------------------------

export interface PendingState {
    readonly paidCents: number;
    readonly leftCents: number;
    /** Paid in full: what the steps add up to reaches the amount. */
    readonly settled: boolean;
    readonly overdue: boolean;
}

export function pendingState(amountCents: number, steps: readonly { amountCents: number }[], dueOn: string | null, today: string): PendingState {
    const paid = steps.reduce((sum, step) => sum + step.amountCents, 0);
    const left = Math.max(0, amountCents - paid);
    return { paidCents: paid, leftCents: left, settled: left === 0, overdue: left > 0 && dueOn !== null && dueOn < today };
}

export interface ProjectionMonth {
    /** "YYYY-MM"; "overdue" collects what was due before this month. */
    readonly month: string;
    readonly inCents: number;
    readonly outCents: number;
    /** In minus out, added up from the first month. */
    readonly runningCents: number;
}

/** What is left of open payments, month by month from this one; undated ones fall in this month. */
export function groupProjection(payments: readonly { direction: "in" | "out"; leftCents: number; dueOn: string | null }[], today: string): ProjectionMonth[] {
    const thisMonth = today.slice(0, 7);
    const byMonth = new Map<string, { in: number; out: number }>();
    for (const payment of payments) {
        if (payment.leftCents <= 0) continue;
        const month = payment.dueOn && payment.dueOn.slice(0, 7) < thisMonth ? "overdue" : (payment.dueOn?.slice(0, 7) ?? thisMonth);
        const slot = byMonth.get(month) ?? { in: 0, out: 0 };
        slot[payment.direction] += payment.leftCents;
        byMonth.set(month, slot);
    }
    // "overdue" sorts after every "YYYY-MM", so it is put first by hand.
    const months = [...byMonth.keys()].sort((a, b) => (a === "overdue" ? -1 : b === "overdue" ? 1 : a.localeCompare(b)));
    let running = 0;
    return months.map((month) => {
        const slot = byMonth.get(month)!;
        running += slot.in - slot.out;
        return { month, inCents: slot.in, outCents: slot.out, runningCents: running };
    });
}

// Installments --------------------------------------------------------------

export const INSTALLMENT_CYCLES = ["weekly", "biweekly", "monthly"] as const satisfies readonly Cycle[];
export type InstallmentCycle = (typeof INSTALLMENT_CYCLES)[number];

export interface InstallmentSchedule {
    /** Each installment's amount: total plus fees split evenly, the last one carrying the remainder. */
    readonly perInstallmentCents: number;
    readonly lastInstallmentCents: number;
    readonly outstandingCents: number;
    /** The days of the installments still to pay. */
    readonly remaining: readonly { date: string; cents: number }[];
    readonly nextDue: string | null;
    readonly finished: boolean;
}

export function installmentSchedule(plan: { totalCents: number; feeCents: number; installments: number; paidCount: number; cycle: InstallmentCycle; firstDue: string }): InstallmentSchedule {
    const whole = plan.totalCents + plan.feeCents;
    const each = Math.floor(whole / plan.installments);
    const last = whole - each * (plan.installments - 1);
    const remaining: { date: string; cents: number }[] = [];
    for (let index = plan.paidCount; index < plan.installments; index++) {
        remaining.push({ date: stepCycle(plan.firstDue, plan.cycle, index), cents: index === plan.installments - 1 ? last : each });
    }
    return {
        perInstallmentCents: each,
        lastInstallmentCents: last,
        outstandingCents: remaining.reduce((sum, one) => sum + one.cents, 0),
        remaining,
        nextDue: remaining[0]?.date ?? null,
        finished: remaining.length === 0
    };
}

export type EligibilityProblem = "belowMinimum" | "overLimit" | "tooManyInstallments";

/** Whether a provider would split a purchase, and if not why; a provider with no limit set lends without one. */
export function installmentEligibility(
    provider: { limitCents: number | null; minPurchaseCents: number | null; maxInstallments: number | null },
    outstandingCents: number,
    purchaseCents: number,
    installments: number
): { readonly availableCents: number | null; readonly problems: readonly EligibilityProblem[] } {
    const available = provider.limitCents === null ? null : Math.max(0, provider.limitCents - outstandingCents);
    const problems: EligibilityProblem[] = [];
    if (provider.minPurchaseCents !== null && purchaseCents < provider.minPurchaseCents) problems.push("belowMinimum");
    if (available !== null && purchaseCents > available) problems.push("overLimit");
    if (provider.maxInstallments !== null && installments > provider.maxInstallments) problems.push("tooManyInstallments");
    return { availableCents: available, problems };
}

// Statements and balances ---------------------------------------------------

/**
 * The balance a statement closed on: the bank's running balance after its
 * newest line. Files list oldest first or newest first, so the order is read
 * from the dates at both ends. Null when the format prints no balance.
 */
export function statementClosing(lines: readonly { date: string; balanceCents: number | null }[]): { day: string; cents: number } | null {
    const withBalance = lines.filter((line): line is { date: string; balanceCents: number } => line.balanceCents !== null);
    if (withBalance.length === 0) return null;
    const first = withBalance[0]!;
    const last = withBalance.at(-1)!;
    const closing = first.date > last.date ? first : last;
    return { day: closing.date, cents: closing.balanceCents };
}

/** The movement that brings the books' balance to the bank's: income when the bank holds more, an expense when less, none when they agree. */
export function balanceAdjustment(bookCents: number, bankCents: number): { type: "income" | "expense"; amountCents: number } | null {
    const difference = bankCents - bookCents;
    if (difference === 0) return null;
    return { type: difference > 0 ? "income" : "expense", amountCents: Math.abs(difference) };
}

// Splits --------------------------------------------------------------------

/** Whether parts split a movement exactly: two or more, each positive, adding up to its amount. */
export function splitAddsUp(amountCents: number, parts: readonly { amountCents: number }[]): boolean {
    return parts.length >= 2 && parts.every((part) => Number.isInteger(part.amountCents) && part.amountCents > 0) && parts.reduce((sum, part) => sum + part.amountCents, 0) === amountCents;
}

// Recurring schedules -------------------------------------------------------

export const BUSINESS_DAY_RULES = ["none", "next", "previous"] as const;
export type BusinessDayRule = (typeof BUSINESS_DAY_RULES)[number];

/** A day moved off a weekend: to the Monday after ("next") or the Friday before ("previous"). Public holidays are not known here. */
export function businessDay(day: string, rule: BusinessDayRule): string {
    if (rule === "none") return day;
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) return day;
    if (rule === "next") return addDays(day, weekday === 6 ? 2 : 1);
    return addDays(day, weekday === 6 ? -1 : -2);
}

/**
 * Recurring patterns that look like the same movement found twice: same type,
 * currency and cycle, concepts that describe the same thing, and averages
 * within a tenth of each other. Each pair is reported once, by id.
 */
export function duplicatePatterns(patterns: readonly { id: string; concept: string; type: string; currency: string; cycle: string; averageCents: number }[]): { id: string; duplicateOf: string }[] {
    const found: { id: string; duplicateOf: string }[] = [];
    for (let i = 0; i < patterns.length; i++) {
        for (let j = i + 1; j < patterns.length; j++) {
            const a = patterns[i]!;
            const b = patterns[j]!;
            if (a.type !== b.type || a.currency !== b.currency || a.cycle !== b.cycle) continue;
            if (amountScore(a.averageCents, b.averageCents) < 0.9) continue;
            const same = conceptIdentityKey(a.concept) === conceptIdentityKey(b.concept) || conceptsDescribeSameMovement(a.concept, b.concept) || conceptsDescribeSameMovement(b.concept, a.concept);
            if (same) found.push({ id: b.id, duplicateOf: a.id });
        }
    }
    return found;
}

// Wishlist ------------------------------------------------------------------

/**
 * The expense that looks like a wish's purchase: on or after the day it was
 * added, in its currency, with its distinctive words in the concept, and -
 * when a price is known - within half of it either way. The closest amount
 * wins, then the newest. Null when nothing is convincing.
 */
export function spotWishPurchase<T extends { id: string; date: string; concept: string; amountCents: number; currency: string }>(
    wish: { name: string; currency: string; addedOn: string; priceCents: number | null },
    expenses: readonly T[]
): T | null {
    const tokens = nameTokens(wish.name);
    if (tokens.length === 0) return null;
    let best: { movement: T; score: number } | null = null;
    for (const movement of expenses) {
        if (movement.currency !== wish.currency || movement.date < wish.addedOn || !textMatchesTokens(movement.concept, tokens)) continue;
        const score = wish.priceCents === null ? 1 : amountScore(movement.amountCents, wish.priceCents);
        if (wish.priceCents !== null && score < 0.5) continue;
        if (!best || score > best.score || (score === best.score && movement.date > best.movement.date)) best = { movement, score };
    }
    return best?.movement ?? null;
}

/** How many days a pending payment is past due, or 0. */
export function daysLate(dueOn: string | null, today: string): number {
    if (!dueOn || dueOn >= today) return 0;
    return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueOn}T00:00:00Z`)) / 86_400_000);
}
