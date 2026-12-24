/**
 * Splitting what is left of a bill into parts ("dividir la cuenta"): N equal
 * parts, or each guest's own percentage. Percentages are basis points
 * (10 000 = 100.00 %), so "33,33" is exact, and the amounts come from
 * `allocate`: the parts always add back up to the bill to the cent, the odd
 * cents going to the parts with the largest remainders.
 *
 * Pure: the order screen shows the parts and charges each one as a payment of
 * its own amount; the server never sees the split, only the payments.
 */

import { allocate, splitEvenly } from "./pricing";

/** 100.00 % in basis points. */
export const WHOLE = 10_000;
export const MIN_PARTS = 2;
export const MAX_PARTS = 20;

/** Why a set of percentages cannot be charged yet; "ok" when it adds up to exactly 100 %. */
export type PercentCheck = "ok" | "under" | "over" | "zero";

/** A part count kept between the limits. */
export function clampParts(parts: number): number {
    return Math.min(MAX_PARTS, Math.max(MIN_PARTS, Math.floor(Number.isFinite(parts) ? parts : MIN_PARTS)));
}

/** `parts` equal percentages adding up to 100 %; the first ones carry the odd basis point. */
export function evenPercents(parts: number): number[] {
    return allocate(WHOLE, Array.from({ length: clampParts(parts) }, () => 1));
}

/** What the percentages still leave to share out: negative when they go past 100 %. */
export function percentLeft(percents: readonly number[]): number {
    return WHOLE - percents.reduce((sum, p) => sum + p, 0);
}

export function checkPercents(percents: readonly number[]): PercentCheck {
    if (percents.some((p) => p <= 0)) return "zero";
    const left = percentLeft(percents);
    return left === 0 ? "ok" : left > 0 ? "under" : "over";
}

/**
 * One part's percentage changed: the last part takes up the difference, so a
 * guest typing "40" on a two-way split leaves the other at 60 without typing.
 * Editing the last part changes only that one; the check then says what is off.
 */
export function setPercent(percents: readonly number[], index: number, value: number): number[] {
    if (index < 0 || index >= percents.length) return [...percents];
    const next = percents.map((p, i) => (i === index ? Math.min(WHOLE, Math.max(0, Math.round(value))) : p));
    const last = next.length - 1;
    if (index === last) return next;
    const others = next.reduce((sum, p, i) => (i === last ? sum : sum + p), 0);
    next[last] = Math.max(0, WHOLE - others);
    return next;
}

/** The parts' amounts in cents: exactly `total` between them. Empty when the percentages do not add up to 100 %. */
export function percentShares(total: number, percents: readonly number[]): number[] {
    if (checkPercents(percents) !== "ok") return [];
    return allocate(Math.max(0, Math.round(total)), percents);
}

/**
 * A percentage as typed, in basis points: "25", "33.33", "33,33" or "12,5 %".
 * Null for anything else, more than two decimals, or past 100 %.
 */
export function parsePercent(text: string): number | null {
    const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim().replace(/\s*%$/, ""));
    if (!match) return null;
    const value = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
    return value <= WHOLE ? value : null;
}

/** A percentage in basis points as an input shows it: "50", "33.33", "12.5". */
export function percentText(percent: number): string {
    const whole = Math.trunc(percent / 100);
    const rest = Math.abs(percent % 100);
    if (rest === 0) return String(whole);
    return `${whole}.${String(rest).padStart(2, "0").replace(/0$/, "")}`;
}

/**
 * A split as the order screen holds it while it is charged: what was left to
 * pay when it was made (`base`, cents), how, and the parts already paid. The
 * amounts are fixed when it is made, so paying one never changes the others.
 */
export interface SplitPlan {
    readonly base: number;
    readonly mode: "even" | "percent";
    readonly parts: number;
    /** Basis points per part, for "percent". */
    readonly percents: readonly number[];
    /** Indexes of the parts already charged. */
    readonly paid: readonly number[];
}

export function newPlan(base: number, parts = MIN_PARTS): SplitPlan {
    const n = clampParts(parts);
    return { base: Math.max(0, Math.round(base)), mode: "even", parts: n, percents: evenPercents(n), paid: [] };
}

/** The parts' amounts in cents, adding up to the base exactly; empty while the percentages do not add up. */
export function planShares(plan: SplitPlan): number[] {
    return plan.mode === "even" ? splitEvenly(plan.base, clampParts(plan.parts)) : percentShares(plan.base, plan.percents);
}

/** A different number of parts: the percentages even out again. Never once a part is paid. */
export function withParts(plan: SplitPlan, parts: number): SplitPlan {
    if (plan.paid.length > 0) return plan;
    const n = clampParts(parts);
    return { ...plan, parts: n, percents: evenPercents(n) };
}
