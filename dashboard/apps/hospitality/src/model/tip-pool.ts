/**
 * How a venue shares its tips at the end of a shift.
 *
 * "none" is how every venue worked before this was a setting, and what a venue
 * that never opens it keeps: each tip stays listed under whoever was named on
 * the check, and the Z suggests the even share among them it always printed.
 * A venue may instead pool the shift's tips and split them:
 *
 * - "equal": the same share for everybody who worked the shift;
 * - "hours": by the minutes each was clocked in - when every one of them has
 *   some; a shift without clock-in for all of them falls back to equal shares;
 * - "points": by points per role (waiter 1, bar 1, kitchen 0.5... editable).
 *
 * Every split hands out the pool to the cent: the odd cents go to the largest
 * remainders (then in name order), so the shares always add up exactly.
 *
 * Pure, in cents.
 */

import { z } from "zod";
import { allocate } from "./pricing";
import type { TipShare } from "./tenders";

export const TIP_POOL_MODES = ["none", "equal", "hours", "points"] as const;
export type TipPoolMode = (typeof TIP_POOL_MODES)[number];

/** The roles a staff profile has (HospitalityStaff.role). */
export const TIP_ROLES = ["waiter", "bar", "kitchen", "cashier", "manager"] as const;
export type TipRole = (typeof TIP_ROLES)[number];

/** Points per role unless the venue says otherwise. */
export const DEFAULT_ROLE_POINTS: Readonly<Record<TipRole, number>> = { waiter: 1, bar: 1, kitchen: 0.5, cashier: 1, manager: 1 };

/** The most points one role may have; points go in hundredths. */
export const MAX_POINTS = 10;

const points = z.number().min(0).max(MAX_POINTS).transform((x) => Math.round(x * 100) / 100);

export const tipPoolSchema = z.object({
    mode: z.enum(TIP_POOL_MODES).default("none"),
    points: z.object(Object.fromEntries(TIP_ROLES.map((r) => [r, points.optional()])) as Record<TipRole, z.ZodOptional<typeof points>>).default({})
});
export type TipPoolInput = z.input<typeof tipPoolSchema>;

export interface TipPool {
    readonly mode: TipPoolMode;
    readonly points: Readonly<Record<TipRole, number>>;
}

export const DEFAULT_TIP_POOL: TipPool = { mode: "none", points: DEFAULT_ROLE_POINTS };

/** A stored tipPool column read total: missing or unreadable is no pooling, with the default points. */
export function readTipPool(raw: unknown): TipPool {
    const parsed = tipPoolSchema.safeParse(raw ?? {});
    if (!parsed.success) return DEFAULT_TIP_POOL;
    const own = parsed.data.points as Partial<Record<TipRole, number>>;
    return { mode: parsed.data.mode, points: Object.fromEntries(TIP_ROLES.map((r) => [r, own[r] ?? DEFAULT_ROLE_POINTS[r]])) as Record<TipRole, number> };
}

/** A role's points, a role nobody knows counting as a waiter's. */
export function pointsOf(pool: TipPool, role: string | null | undefined): number {
    const known = (TIP_ROLES as readonly string[]).includes(role ?? "") ? (role as TipRole) : "waiter";
    return pool.points[known] ?? DEFAULT_ROLE_POINTS[known];
}

/** Somebody who worked the shift: their role when they have a profile, their minutes when they clocked in. */
export interface PoolMember {
    readonly name: string;
    readonly role?: string | null;
    readonly minutes?: number | null;
}

/** What a split was worked out by: the rule asked for, or equal shares when it could not be. */
export type SplitBasis = "equal" | "hours" | "points";

export interface PoolSplit {
    readonly basis: SplitBasis;
    /** The rule asked for "hours" or "points" and fell back to equal shares (no clock-in for everybody, no points). */
    readonly fellBack: boolean;
    readonly shares: TipShare[];
}

/**
 * The pool shared among the people who worked the shift, by the venue's rule.
 * Each person is counted once (by name, ignoring case and spaces); a person
 * whose role has 0 points takes no share. With nobody, or nothing to share,
 * there are no shares.
 */
export function splitPool(total: number, members: readonly PoolMember[], pool: TipPool): PoolSplit {
    const seen = new Set<string>();
    const people = members
        .map((m) => ({ ...m, name: m.name.trim() }))
        .filter((m) => {
            const key = m.name.toLowerCase();
            if (key === "" || seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    const wanted: SplitBasis = pool.mode === "hours" ? "hours" : pool.mode === "points" ? "points" : "equal";
    if (total <= 0 || people.length === 0) return { basis: wanted, fellBack: false, shares: [] };
    const byHours = wanted === "hours" && people.every((p) => (p.minutes ?? 0) > 0);
    // Points in hundredths, so the weights are whole numbers.
    const pointWeights = people.map((p) => Math.round(pointsOf(pool, p.role) * 100));
    const byPoints = wanted === "points" && pointWeights.some((w) => w > 0);
    const basis: SplitBasis = byHours ? "hours" : byPoints ? "points" : "equal";
    const weights = byHours ? people.map((p) => Math.round(p.minutes ?? 0)) : byPoints ? pointWeights : people.map(() => 1);
    const parts = largestRemainder(total, weights);
    return {
        basis,
        fellBack: basis !== wanted,
        shares: people.flatMap((p, i) => (weights[i]! > 0 ? [{ name: p.name, amount: parts[i] ?? 0 }] : []))
    };
}

/**
 * `total` cents in proportion to `weights`, whole cents that add up to `total`
 * exactly: each takes the floor of its exact part, and the cents left go one
 * each to the largest remainders (ties in order).
 */
export function largestRemainder(total: number, weights: readonly number[]): number[] {
    return allocate(Math.max(0, Math.trunc(total)), weights.map((w) => Math.max(0, w)));
}

/** A tip paid in cash, as against card, Bizum and every other way to pay. */
export const cashTip = (method: string) => method === "cash";

/** The tips split by how they were paid: in cash, and every other way (card above all). */
export function cashAndCard(rows: ReadonlyArray<{ readonly method: string; readonly tip: number }>): { cash: number; card: number } {
    let cash = 0;
    let card = 0;
    for (const row of rows) {
        if (cashTip(row.method)) cash += row.tip;
        else card += row.tip;
    }
    return { cash, card };
}

/** "0,5" or "1" typed -> points; null when it is not 0 to 10 with at most two decimals. */
export function typedPoints(text: string): number | null {
    const clean = text.trim().replace(",", ".");
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(clean)) return null;
    const value = Number(clean);
    return value <= MAX_POINTS ? value : null;
}

/** Points as a person types them: "0.5" in the venue's own way of writing decimals is left to the screen. */
export function pointsText(value: number): string {
    return String(Math.round(value * 100) / 100);
}
