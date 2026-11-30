/**
 * The arithmetic of a loyalty program: what a paid check earns, what a
 * customer may redeem on a check, and what a refund takes back.
 *
 * A venue group runs one program, off until a manager turns it on, of one of
 * two kinds:
 *
 * - points: `pointsPerEuro` points for every whole euro (unit of currency)
 *   paid, never on the tip, the service charge or a delivery fee. 100 points
 *   take `centsPer100` cents off a later check, at least `minRedeem` at a time.
 * - stamps: one stamp per item bought from the chosen categories (every
 *   product when none are chosen); `stampsForReward` stamps make the next one
 *   free ("with 9, the 10th coffee is free").
 *
 * Earning rounds down (a part of a euro earns nothing), a refund takes back
 * its share rounded up (so a check refunded in full takes back exactly what it
 * earned), and a redemption is never worth more than what it comes off.
 *
 * Pure: the server decides with this, the till shows the same numbers first.
 */

import { z } from "zod";
import { lineTotal, unitWithModifiers, type PricedLine } from "./pricing";

export const LOYALTY_KINDS = ["off", "points", "stamps"] as const;
export type LoyaltyKind = (typeof LOYALTY_KINDS)[number];
export type LoyaltyUnit = Exclude<LoyaltyKind, "off">;

export interface LoyaltyProgram {
    readonly kind: LoyaltyKind;
    readonly pointsPerEuro: number;
    readonly centsPer100: number;
    readonly minRedeem: number;
    readonly stampsForReward: number;
    readonly stampCategoryIds: readonly string[];
}

/** A group that never set a program: off, with the values it opens on when turned on. */
export const DEFAULT_PROGRAM: LoyaltyProgram = {
    kind: "off",
    pointsPerEuro: 1,
    centsPer100: 500,
    minRedeem: 100,
    stampsForReward: 9,
    stampCategoryIds: []
};

export const programSchema = z.object({
    kind: z.enum(LOYALTY_KINDS),
    pointsPerEuro: z.number().int().min(1).max(100),
    centsPer100: z.number().int().min(1).max(100_000),
    minRedeem: z.number().int().min(1).max(100_000),
    stampsForReward: z.number().int().min(2).max(50),
    stampCategoryIds: z.array(z.string().uuid()).max(200)
});

/** A stored program read total: a missing row or an unreadable field falls back to the default. */
export function readProgram(row: Partial<Record<keyof LoyaltyProgram, unknown>> | null | undefined): LoyaltyProgram {
    if (!row) return DEFAULT_PROGRAM;
    const shape = programSchema.shape;
    const pick = <K extends keyof LoyaltyProgram>(key: K): LoyaltyProgram[K] => {
        const parsed = shape[key].safeParse(row[key]);
        return (parsed.success ? parsed.data : DEFAULT_PROGRAM[key]) as LoyaltyProgram[K];
    };
    return {
        kind: pick("kind"),
        pointsPerEuro: pick("pointsPerEuro"),
        centsPer100: pick("centsPer100"),
        minRedeem: pick("minRedeem"),
        stampsForReward: pick("stampsForReward"),
        stampCategoryIds: pick("stampCategoryIds")
    };
}

/** The unit a program counts in, or null while it is off. */
export function unitOf(program: Pick<LoyaltyProgram, "kind">): LoyaltyUnit | null {
    return program.kind === "off" ? null : program.kind;
}

/**
 * What a paid check earns points on: what it charged, less its service charge
 * and any fee that is not a sale (delivery). Tips are never part of a total.
 */
export function earningBase(totals: { readonly total: number; readonly service: number }, fees = 0): number {
    return Math.max(0, totals.total - Math.max(0, totals.service) - Math.max(0, fees));
}

/** Points earned on `base` cents: whole euros only, rounded down. */
export function pointsEarned(base: number, program: Pick<LoyaltyProgram, "pointsPerEuro">): number {
    if (base <= 0) return 0;
    return Math.floor((Math.floor(base) * program.pointsPerEuro) / 100);
}

export interface StampLine extends PricedLine {
    readonly id: string;
    readonly categoryId: string | null;
}

/** Whether a product of `categoryId` stamps the card: in a chosen category, or any when none are chosen. */
export function stamps(categoryId: string | null, program: Pick<LoyaltyProgram, "stampCategoryIds">): boolean {
    if (program.stampCategoryIds.length === 0) return true;
    return categoryId !== null && program.stampCategoryIds.includes(categoryId);
}

/**
 * Stamps a paid check earns: one per item of a stamping category that was
 * charged for. A comped line earns none, and the item taken free as the
 * reward earns none either.
 */
export function stampsEarned(lines: readonly StampLine[], program: Pick<LoyaltyProgram, "stampCategoryIds">, rewardLineId: string | null = null): number {
    let count = 0;
    for (const line of lines) {
        if (line.status === "void" || !stamps(line.categoryId, program)) continue;
        if (lineTotal(line) <= 0) continue;
        count += Math.max(0, line.quantity - (line.id === rewardLineId ? 1 : 0));
    }
    return count;
}

/** What `points` take off a check, in cents, rounded down. */
export function pointsValue(points: number, program: Pick<LoyaltyProgram, "centsPer100">): number {
    if (points <= 0) return 0;
    return Math.floor((points * program.centsPer100) / 100);
}

/** The most points one check takes: what is there, and no more than it is worth. */
export function maxRedeemable(available: number, due: number, program: Pick<LoyaltyProgram, "centsPer100">): number {
    if (available <= 0 || due <= 0) return 0;
    return Math.max(0, Math.min(available, Math.floor((due * 100) / program.centsPer100)));
}

export type RedeemProblem = "loyalty.off" | "loyalty.notEnough" | "loyalty.belowMinimum" | "loyalty.tooMuch" | "loyalty.nothingToRedeem";

/**
 * Why `points` cannot come off a check that owes `due` (before any reward),
 * or null when they can. A redemption below the minimum, above the balance,
 * or worth more than the check is refused, never trimmed silently.
 */
export function redeemProblem(points: number, available: number, due: number, program: LoyaltyProgram): RedeemProblem | null {
    if (program.kind !== "points") return "loyalty.off";
    if (due <= 0) return "loyalty.nothingToRedeem";
    if (points < program.minRedeem) return "loyalty.belowMinimum";
    if (points > available) return "loyalty.notEnough";
    if (pointsValue(points, program) > due) return "loyalty.tooMuch";
    return null;
}

/** The line a stamp reward makes free: the dearest stamping item not already discounted, or null. */
export function rewardLine<T extends StampLine>(lines: readonly T[], program: Pick<LoyaltyProgram, "stampCategoryIds">): T | null {
    let best: T | null = null;
    for (const line of lines) {
        if (line.status === "void" || line.discount || !stamps(line.categoryId, program) || lineTotal(line) <= 0) continue;
        if (!best || unitWithModifiers(line) > unitWithModifiers(best)) best = line;
    }
    return best;
}

/** What a stamp reward takes off its line: one item with its extras, never more than the line. */
export function rewardValue(line: PricedLine): number {
    return Math.max(0, Math.min(unitWithModifiers(line), unitWithModifiers(line) * line.quantity - Math.max(0, line.promoOff ?? 0)));
}

/**
 * What a refund takes back of what a check earned. Worked out on everything
 * given back so far, so several partial refunds never take back more than was
 * earned, and refunding the whole check takes back all of it.
 */
export function reversal(earned: number, alreadyReversed: number, refundedSoFar: number, paidTotal: number): number {
    if (earned <= 0) return 0;
    const share = paidTotal <= 0 || refundedSoFar >= paidTotal ? earned : Math.ceil((earned * Math.max(0, refundedSoFar)) / paidTotal);
    return Math.max(0, Math.min(earned, share) - Math.max(0, alreadyReversed));
}

/** Letters a card code is made of: no 0/O or 1/I/L, so it is read aloud and typed without doubt. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 8;

/** A new card code from random bytes (at least `CODE_LENGTH` of them). */
export function cardCode(bytes: ArrayLike<number>): string {
    let out = "";
    for (let i = 0; i < CODE_LENGTH; i += 1) out += CODE_ALPHABET[(bytes[i] ?? 0) % CODE_ALPHABET.length];
    return out;
}

/** A typed or scanned code as stored: capitals, no spaces or dashes; null when it cannot be one. */
export function readCardCode(raw: string): string | null {
    const code = raw.toUpperCase().replace(/[\s-]/g, "");
    return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

/** A phone as a search matches it: its digits only. */
export function phoneKey(phone: string): string {
    return phone.replace(/\D/g, "");
}

/** The products bought most often, by quantity, best first; ties by name. */
export function favorites(lines: ReadonlyArray<{ readonly name: string; readonly quantity: number }>, take = 3): string[] {
    const count = new Map<string, number>();
    for (const line of lines) count.set(line.name, (count.get(line.name) ?? 0) + line.quantity);
    return [...count.entries()]
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, take)
        .map(([name]) => name);
}
