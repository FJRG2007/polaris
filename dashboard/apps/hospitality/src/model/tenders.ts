/**
 * The venue's own ways to pay - meal vouchers, gift cards, a house account -
 * beside the built-in cash, card and Bizum, and the venue's tip settings.
 *
 * A payment taken with one is stored with the method `tender:<id>`, so every
 * per-method sum (the Z, what can be given back) keeps working on the stored
 * text alone. A tender is never deleted, only archived: an old Z or receipt
 * still finds its name.
 *
 * Each tender says whether it sits in the drawer (counted as cash at close),
 * whether change is given in cash when it is worth more than the bill, and
 * whether a refund goes back the same way or in cash.
 *
 * Pure, in cents.
 */

import { z } from "zod";
import { allocate } from "./pricing";

export const TENDER_PREFIX = "tender:";

/** `tender:<uuid>`, the stored method of a payment made with a venue tender. */
export const TENDER_METHOD = /^tender:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const tenderSchema = z.object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(40),
    /** What it pays with stays in the drawer and is counted with the cash at close. */
    inDrawer: z.boolean().default(false),
    /** Worth more than the bill: the difference is handed back in cash. */
    change: z.boolean().default(false),
    /** A refund goes back this way (true) or in cash (false). */
    refundSameWay: z.boolean().default(true),
    /** No longer offered; kept so old payments still show its name. */
    archived: z.boolean().default(false)
});
export type Tender = z.infer<typeof tenderSchema>;

/** A venue's whole list, as saved: at most 20, names unique (ignoring case) among those offered. */
export const tenderList = z
    .array(tenderSchema)
    .max(20)
    .refine((all) => new Set(all.map((x) => x.id)).size === all.length, { message: "duplicate id" })
    .refine((all) => {
        const names = all.filter((x) => !x.archived).map((x) => x.name.toLowerCase());
        return new Set(names).size === names.length;
    }, { message: "duplicate name" });

/** A stored tenders column read total: anything unreadable is dropped, never a crash. */
export function readTenders(raw: unknown): Tender[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((row) => {
        const parsed = tenderSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
    });
}

export function tenderMethod(id: string): string {
    return `${TENDER_PREFIX}${id}`;
}

/** The tender a stored method names, if it is one of the venue's (archived included). */
export function tenderOf(method: string, tenders: readonly Tender[]): Tender | null {
    if (!method.startsWith(TENDER_PREFIX)) return null;
    const id = method.slice(TENDER_PREFIX.length);
    return tenders.find((x) => x.id === id) ?? null;
}

/** Whether what a payment with this method brought in sits in the drawer. */
export function inDrawer(method: string, tenders: readonly Tender[]): boolean {
    return method === "cash" || (tenderOf(method, tenders)?.inDrawer ?? false);
}

/** Whether a payment with this method may be handed over for more than it pays (change in cash). */
export function givesChange(method: string, tenders: readonly Tender[]): boolean {
    return method === "cash" || (tenderOf(method, tenders)?.change ?? false);
}

/** The way money paid with `method` goes back: the same, or cash for a tender that says so. */
export function refundAs(method: string, tenders: readonly Tender[]): string {
    const tender = tenderOf(method, tenders);
    return tender && !tender.refundSameWay ? "cash" : method;
}

/**
 * A stored method's name: a built-in one through its message key, a venue
 * tender by its own name, anything else (a tender since removed) as "Other".
 */
export function methodLabel(method: string, tenders: readonly Tender[], t: (key: never) => string): string {
    const tender = tenderOf(method, tenders);
    if (tender) return tender.name;
    const builtIn = ["cash", "card", "bizum", "account"].includes(method) ? method : "other";
    return t(`pay.methods.${builtIn}` as never);
}

/** Suggested tip percentages a venue may offer: whole numbers 1-50, at most 4, no repeats, ascending. */
export const tipPercentList = z
    .array(z.number().int().min(1).max(50))
    .max(4)
    .transform((all) => [...new Set(all)].sort((a, b) => a - b));

/** The stored percentages read total; unreadable falls back to the defaults. */
export function readTipPercents(raw: unknown): number[] {
    const parsed = tipPercentList.safeParse(raw);
    return parsed.success && parsed.data.length > 0 ? parsed.data : [...DEFAULT_TIP_PERCENTS];
}

export const DEFAULT_TIP_PERCENTS = [5, 10, 15] as const;

/** A tip of `percent` on `amount`, rounded to the cent. */
export function tipFor(amount: number, percent: number): number {
    return Math.round((amount * percent) / 100);
}

export interface TipShare {
    readonly name: string;
    readonly amount: number;
}

/**
 * The shift's tips shared among the people who worked it: by the minutes each
 * was clocked in when every one of them has some, else in equal parts. The
 * shares always add up to the total exactly (the odd cents go to the largest
 * remainders, then in order).
 */
export function splitTips(total: number, people: ReadonlyArray<{ name: string; minutes?: number }>): { mode: "hours" | "equal"; shares: TipShare[] } {
    if (total <= 0 || people.length === 0) return { mode: "equal", shares: [] };
    const byHours = people.every((p) => (p.minutes ?? 0) > 0);
    const weights = people.map((p) => (byHours ? (p.minutes ?? 0) : 1));
    const parts = allocate(total, weights);
    return { mode: byHours ? "hours" : "equal", shares: people.map((p, i) => ({ name: p.name, amount: parts[i] ?? 0 })) };
}
