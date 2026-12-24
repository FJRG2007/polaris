/**
 * Gift cards and vouchers a venue issues.
 *
 * A gift card is stored value: sold for money, spent as a payment in as many
 * goes as it takes, topped up, and owed by the venue until it is spent (the
 * liability). A voucher is a discount on a check under its own rules - a
 * percent or an amount off, free items, 2x1 - limited to some products or
 * categories (drinks only, drinks excluded), to days, hours and dates, to a
 * minimum spend, to some covers of the table, to one use or several, and to
 * some venues.
 *
 * Every card carries a code no one can guess: 15 characters drawn from a
 * cryptographic source over an alphabet with no look-alikes (no 0/O, 1/I/L,
 * U), and a Luhn mod 30 check character, so a typo is caught at the till
 * before any lookup. About 73 bits: guessing one is not a strategy.
 *
 * Pure, in integer cents. The discount reuses the promotions engine.
 */

import { z } from "zod";
import { allocate, unitWithModifiers } from "./pricing";
import { promotionOff, type Promotion, type PromoLine } from "./promotions";
import { CHANNELS, inWindow, type Channel, type Clock } from "./availability";

export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const N = CODE_ALPHABET.length;
export const CODE_BODY = 15;
export const CODE_LENGTH = CODE_BODY + 1;

export const CARD_KINDS = ["giftCard", "voucher"] as const;
export type CardKind = (typeof CARD_KINDS)[number];

/** Ways a gift card is paid for when it is sold or topped up. */
export const SALE_METHODS = ["cash", "card", "bizum", "other"] as const;
export type SaleMethod = (typeof SALE_METHODS)[number];

/** How long a till keeps a card's money or use for one open check. */
export const HOLD_MINUTES = 240;

function checkChar(body: string): string {
    let sum = 0;
    let factor = 2;
    for (let i = body.length - 1; i >= 0; i -= 1) {
        const at = CODE_ALPHABET.indexOf(body[i] ?? "");
        let addend = factor * at;
        factor = factor === 2 ? 1 : 2;
        addend = Math.floor(addend / N) + (addend % N);
        sum += addend;
    }
    return CODE_ALPHABET[(N - (sum % N)) % N]!;
}

/** A fresh code: uniform over the alphabet (rejection sampling), check character last. */
export function newCode(random: (bytes: Uint8Array) => Uint8Array = (b) => globalThis.crypto.getRandomValues(b)): string {
    // 240 is the largest multiple of 30 below 256: a byte above it is drawn again, so no character is likelier.
    const limit = Math.floor(256 / N) * N;
    let body = "";
    while (body.length < CODE_BODY) {
        for (const byte of random(new Uint8Array(32))) {
            if (byte < limit && body.length < CODE_BODY) body += CODE_ALPHABET[byte % N];
        }
    }
    return body + checkChar(body);
}

/**
 * What was typed or scanned, as a code: case, spaces and dashes ignored. A
 * character outside the alphabet or a wrong check character is a typo (null),
 * refused before any lookup instead of guessed at.
 */
export function readCode(typed: string): string | null {
    const clean = typed.toUpperCase().replace(/[\s\-_.]/g, "");
    if (clean.length !== CODE_LENGTH) return null;
    if ([...clean].some((c) => !CODE_ALPHABET.includes(c))) return null;
    return checkChar(clean.slice(0, CODE_BODY)) === clean.slice(CODE_BODY) ? clean : null;
}

/** "ABCD-EFGH-JKMN-PQRS", the way a code is printed and read out. */
export function formatCode(code: string): string {
    return code.match(/.{1,4}/g)?.join("-") ?? code;
}

/** The last four characters, what a screen shows of a card. */
export function last4(code: string): string {
    return code.slice(-4);
}

const ids = z.array(z.string().uuid()).max(500);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const VOUCHER_DISCOUNTS = ["percent", "amount", "item", "multibuy"] as const;
export type VoucherDiscount = (typeof VOUCHER_DISCOUNTS)[number];

/**
 * A voucher's discount and limits. `value`: percent in basis points, an
 * amount in cents off the check, or a number of free items.
 */
export const voucherRules = z
    .object({
        discount: z.enum(VOUCHER_DISCOUNTS),
        value: z.number().int().min(0).max(10_000_000).default(0),
        buy: z.number().int().min(0).max(20).default(0),
        pay: z.number().int().min(0).max(19).default(0),
        /** Only these (empty: everything). */
        productIds: ids.default([]),
        categoryIds: ids.default([]),
        /** Never these: "drinks apart". */
        excludeProductIds: ids.default([]),
        excludeCategoryIds: ids.default([]),
        days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
        fromMinute: z.number().int().min(0).max(1439).nullable().default(null),
        toMinute: z.number().int().min(0).max(1439).nullable().default(null),
        channels: z.array(z.enum(CHANNELS)).max(3).default([]),
        /** The check must come to at least this (cents) before the voucher. */
        minSpend: z.number().int().min(0).max(10_000_000).default(0),
        /** For at most this many guests of the table (null: the whole table). */
        maxCovers: z.number().int().min(1).max(100).nullable().default(null),
        /** Never more than this off (cents; null: no cap). */
        maxOff: z.number().int().min(1).max(10_000_000).nullable().default(null)
    })
    .superRefine((r, ctx) => {
        if (r.discount === "percent" && (r.value < 1 || r.value > 10_000)) ctx.addIssue({ code: "custom", path: ["value"], message: "percent" });
        if (r.discount === "amount" && r.value < 1) ctx.addIssue({ code: "custom", path: ["value"], message: "amount" });
        if (r.discount === "item" && (r.value < 1 || r.value > 20)) ctx.addIssue({ code: "custom", path: ["value"], message: "item" });
        if (r.discount === "multibuy" && !(r.buy >= 2 && r.pay >= 1 && r.pay < r.buy)) ctx.addIssue({ code: "custom", path: ["buy"], message: "multibuy" });
    });
export type VoucherRules = z.infer<typeof voucherRules>;

/** A stored rules column read total: unreadable is null (the voucher takes nothing off), never a crash. */
export function readRules(raw: unknown): VoucherRules | null {
    const parsed = voucherRules.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

const id = z.string().uuid();
const cents = z.number().int().min(0).max(10_000_000);
const text = (max: number) => z.string().trim().max(max).default("");

const cardDates = {
    startsOn: day.nullable().default(null),
    expiresOn: day.nullable().default(null),
    /** Where it is taken (empty: every venue). */
    venueIds: z.array(id).max(200).default([])
};

function datesInOrder(c: { startsOn: string | null; expiresOn: string | null }, ctx: z.RefinementCtx) {
    if (c.startsOn && c.expiresOn && c.startsOn > c.expiresOn) ctx.addIssue({ code: "custom", path: ["expiresOn"], message: "dates" });
}

/** Selling a gift card at the till: its id and the sale's are the device's, so a retry sells one. */
export const sellGiftCardInput = z
    .object({
        id,
        moveId: id,
        venueId: id,
        amount: cents.refine((c) => c >= 100, { message: "min" }),
        method: z.enum(SALE_METHODS),
        recipient: text(60),
        message: text(140),
        ...cardDates
    })
    .superRefine(datesInOrder);
export type SellGiftCardInput = z.infer<typeof sellGiftCardInput>;

export const topUpInput = z.object({ moveId: id, venueId: id, cardId: id.optional(), code: z.string().trim().min(1).max(40), amount: cents.refine((c) => c >= 100), method: z.enum(SALE_METHODS) });
export type TopUpInput = z.infer<typeof topUpInput>;

/** Issuing vouchers, one or a whole campaign at once. */
export const issueVouchersInput = z
    .object({
        venueId: id,
        batchId: id,
        label: z.string().trim().min(1).max(60),
        count: z.number().int().min(1).max(500),
        /** Uses each (0: no limit). */
        maxUses: z.number().int().min(0).max(1000).default(1),
        recipient: text(60),
        message: text(140),
        rules: voucherRules,
        ...cardDates
    })
    .superRefine(datesInOrder);
export type IssueVouchersInput = z.infer<typeof issueVouchersInput>;

export const codeInput = z.object({ venueId: id, code: z.string().trim().min(1).max(40) });
export const voucherOnOrderInput = z.object({ orderId: id, code: z.string().trim().max(40) });
export const voidCardInput = z.object({ venueId: id, id, reason: z.string().trim().min(1).max(200) });
export const reissueInput = z.object({ venueId: id, id, reason: z.string().trim().min(1).max(200) });
export const cardListInput = z.object({
    venueId: id,
    kind: z.enum(CARD_KINDS),
    /** Part of a code (its last characters), a recipient or a campaign. */
    search: z.string().trim().max(60).default(""),
    status: z.enum(["all", "live", "spent", "expired", "void"]).default("all"),
    cursor: z.string().uuid().nullable().default(null)
});
export type CardListInput = z.infer<typeof cardListInput>;

/** What the rules of a card need to know of it, as stored. */
export interface CardState {
    readonly kind: string;
    readonly status: string;
    readonly venueId: string;
    readonly venueIds: readonly string[];
    readonly balance: number;
    readonly uses: number;
    readonly maxUses: number;
    readonly startsOn: string | null;
    readonly expiresOn: string | null;
}

/** Why a card cannot be taken at the till, as a message key under `gift.refusals`. */
export type Refusal =
    | "typo" | "unknown" | "void" | "otherVenue" | "notYet" | "expired" | "usedUp" | "empty" | "inUse" | "short"
    | "isGiftCard" | "isVoucher" | "notNow" | "channel" | "minSpend" | "covers" | "nothingEligible";

/** The card's own state on a day: void, venue, dates, uses, money. Null when it can be taken. */
export function cardRefusal(card: CardState, at: { readonly venueId: string; readonly date: string }): Refusal | null {
    if (card.status === "void") return "void";
    if (card.venueIds.length > 0 && !card.venueIds.includes(at.venueId)) return "otherVenue";
    if (card.startsOn && at.date < card.startsOn) return "notYet";
    if (card.expiresOn && at.date > card.expiresOn) return "expired";
    if (card.kind === "voucher" && card.maxUses > 0 && card.uses >= card.maxUses) return "usedUp";
    if (card.kind === "giftCard" && card.balance <= 0) return "empty";
    return null;
}

/** A hold another open check has on the card, while it lasts. */
export interface Hold {
    readonly orderId: string;
    readonly amount: number;
    readonly expiresAt: number;
}

/** What a gift card can pay for `orderId` now: its balance less what other checks hold. */
export function available(balance: number, holds: readonly Hold[], orderId: string | null, now: number): number {
    const held = holds.filter((h) => h.orderId !== orderId && h.expiresAt > now).reduce((s, h) => s + h.amount, 0);
    return Math.max(0, balance - held);
}

/** Whether another open check holds this voucher's last use. */
export function voucherHeldElsewhere(card: CardState, holds: readonly Hold[], orderId: string, now: number): boolean {
    if (card.maxUses === 0) return false;
    const others = holds.filter((h) => h.orderId !== orderId && h.expiresAt > now).length;
    return card.uses + others >= card.maxUses;
}

function selected(rules: VoucherRules, line: PromoLine): boolean {
    if (line.productId && rules.excludeProductIds.includes(line.productId)) return false;
    if (line.categoryId && rules.excludeCategoryIds.includes(line.categoryId)) return false;
    if (rules.productIds.length === 0 && rules.categoryIds.length === 0) return true;
    return (line.productId !== null && rules.productIds.includes(line.productId)) || (line.categoryId !== null && rules.categoryIds.includes(line.categoryId));
}

export interface VoucherContext {
    readonly channel: Channel;
    /** The venue's clock now (when the voucher is applied or the check reworked). */
    readonly clock: Clock;
    readonly covers: number;
    /** Lines an automatic promotion already took something off: a voucher never stacks on them. */
    readonly taken?: ReadonlySet<string>;
}

export interface VoucherResult {
    readonly lines: ReadonlyMap<string, number>;
    readonly off: number;
    readonly refusal: Refusal | null;
}

const live = (l: PromoLine) => l.status !== "void" && l.quantity > 0 && unitWithModifiers(l) > 0;

/**
 * What a voucher takes off a check, line by line, or why it takes nothing.
 * Lines with a discount of their own, or one a promotion already took
 * something off, are left alone; the minimum spend is measured on every live
 * line of the check.
 */
export function voucherDiscount(rules: VoucherRules, lines: readonly PromoLine[], ctx: VoucherContext): VoucherResult {
    const none = (refusal: Refusal): VoucherResult => ({ lines: new Map(), off: 0, refusal });
    if (rules.channels.length > 0 && !rules.channels.includes(ctx.channel)) return none("channel");
    if (!inWindow(rules.days, rules.fromMinute, rules.toMinute, ctx.clock)) return none("notNow");
    const spent = lines.filter(live).reduce((s, l) => s + unitWithModifiers(l) * l.quantity, 0);
    if (spent < rules.minSpend) return none("minSpend");
    if (rules.maxCovers !== null && rules.discount !== "item" && rules.discount !== "amount" && ctx.covers <= 0) return none("covers");
    const open = lines.filter((l) => live(l) && !l.discount && !ctx.taken?.has(l.id) && selected(rules, l));
    if (open.length === 0) return none("nothingEligible");
    let off = new Map<string, number>();
    if (rules.discount === "amount") {
        const room = open.map((l) => unitWithModifiers(l) * l.quantity);
        const amount = Math.min(rules.value, room.reduce((a, b) => a + b, 0));
        const shares = allocate(amount, room);
        open.forEach((l, i) => shares[i] && off.set(l.id, Math.min(shares[i]!, room[i]!)));
    } else if (rules.discount === "item") {
        // The dearest eligible items are free, up to the voucher's count; ties by line id, so any order gives the same.
        const units = open
            .flatMap((l) => Array.from({ length: Math.min(l.quantity, 100) }, () => ({ id: l.id, price: unitWithModifiers(l) })))
            .sort((a, b) => b.price - a.price || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .slice(0, rules.value);
        for (const u of units) off.set(u.id, (off.get(u.id) ?? 0) + u.price);
    } else {
        const promo: Promotion = {
            id: "voucher", name: "", kind: rules.discount, value: rules.value, buy: rules.buy, pay: rules.pay,
            productIds: [], categoryIds: [], slots: [], days: [], fromMinute: null, toMinute: null, startsOn: null, endsOn: null,
            channels: [], code: null, manual: false, active: true, position: 0
        };
        off = promotionOff(promo, open);
    }
    let total = [...off.values()].reduce((a, b) => a + b, 0);
    // For some of the table only: its share of what the whole table would get.
    let cap = rules.maxOff ?? Number.POSITIVE_INFINITY;
    if (rules.maxCovers !== null && rules.discount !== "item" && rules.discount !== "amount" && ctx.covers > rules.maxCovers) {
        cap = Math.min(cap, Math.floor((total * rules.maxCovers) / ctx.covers));
    }
    if (total > cap) {
        const keys = [...off.keys()].sort();
        const shares = allocate(cap, keys.map((k) => off.get(k) ?? 0));
        off = new Map(keys.map((k, i) => [k, Math.min(shares[i] ?? 0, off.get(k) ?? 0)]));
        total = [...off.values()].reduce((a, b) => a + b, 0);
    }
    for (const [k, v] of off) if (v <= 0) off.delete(k);
    return total > 0 ? { lines: off, off: total, refusal: null } : none("nothingEligible");
}

/** The status a list shows for a card on a day. */
export function cardStatus(card: CardState, date: string): "live" | "spent" | "expired" | "void" {
    if (card.status === "void") return "void";
    if (card.expiresOn && date > card.expiresOn) return "expired";
    if (card.kind === "giftCard" ? card.balance <= 0 : card.maxUses > 0 && card.uses >= card.maxUses) return "spent";
    return "live";
}

/** A day `months` after `date` (YYYY-MM-DD), clamped to the month's end: the default expiry. */
export function addMonths(date: string, months: number): string {
    const [y, m, d] = date.split("-").map(Number) as [number, number, number];
    const total = (y * 12 + (m - 1)) + months;
    const year = Math.floor(total / 12);
    const month = (total % 12) + 1;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export interface Liability {
    /** What live gift cards still hold: owed to their bearers. */
    readonly outstanding: number;
    readonly live: number;
    /** Money left on cards past their date: no longer owed, not yet revenue until your adviser says so. */
    readonly expired: number;
    readonly expiredCards: number;
}

/** The venue's gift card liability on a day, from each card's balance. */
export function liability(cards: ReadonlyArray<Pick<CardState, "kind" | "status" | "balance" | "expiresOn">>, date: string): Liability {
    let outstanding = 0, live = 0, expired = 0, expiredCards = 0;
    for (const c of cards) {
        if (c.kind !== "giftCard" || c.status === "void" || c.balance <= 0) continue;
        if (c.expiresOn && date > c.expiresOn) {
            expired += c.balance;
            expiredCards += 1;
        } else {
            outstanding += c.balance;
            live += 1;
        }
    }
    return { outstanding, live, expired, expiredCards };
}

/** One sentence of what a voucher gives and its limits: a message key under `gift.rules`, its numbers, and which are money. */
export interface RulePart {
    readonly key: string;
    readonly values: Readonly<Record<string, number>>;
    readonly money?: readonly string[];
}

/** A voucher's rules as sentences, the same on screen and on paper. Product and category names are the caller's. */
export function ruleParts(rules: VoucherRules): RulePart[] {
    const parts: RulePart[] = [];
    if (rules.discount === "percent") parts.push({ key: "percent", values: { rate: rules.value } });
    if (rules.discount === "amount") parts.push({ key: "amount", values: { amount: rules.value }, money: ["amount"] });
    if (rules.discount === "item") parts.push({ key: "item", values: { count: rules.value } });
    if (rules.discount === "multibuy") parts.push({ key: "multibuy", values: { buy: rules.buy, pay: rules.pay } });
    if (rules.productIds.length + rules.categoryIds.length > 0) parts.push({ key: "only", values: { count: rules.productIds.length + rules.categoryIds.length } });
    if (rules.excludeProductIds.length + rules.excludeCategoryIds.length > 0) parts.push({ key: "except", values: { count: rules.excludeProductIds.length + rules.excludeCategoryIds.length } });
    if (rules.minSpend > 0) parts.push({ key: "minSpend", values: { amount: rules.minSpend }, money: ["amount"] });
    if (rules.maxCovers !== null) parts.push({ key: "covers", values: { count: rules.maxCovers } });
    if (rules.maxOff !== null) parts.push({ key: "maxOff", values: { amount: rules.maxOff }, money: ["amount"] });
    if (rules.days.length > 0 && rules.days.length < 7) parts.push({ key: "days", values: { count: rules.days.length } });
    if (rules.fromMinute !== null && rules.toMinute !== null && rules.fromMinute !== rules.toMinute) parts.push({ key: "hours", values: { from: rules.fromMinute, to: rules.toMinute } });
    return parts;
}

/** "13:30" for a minute of the day. */
export function clockText(minute: number): string {
    return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** One rule as a sentence: `say` translates `gift.rules.<key>`, `money` formats cents. Shared by the screen and the paper. */
export function ruleSentence(part: RulePart, say: (key: string, values: Record<string, string | number>) => string, money: (cents: number) => string): string {
    const values: Record<string, string | number> = { ...part.values };
    for (const k of part.money ?? []) values[k] = money(part.values[k] ?? 0);
    if (part.key === "percent") values.rate = `${(part.values.rate ?? 0) / 100}%`;
    if (part.key === "hours") Object.assign(values, { from: clockText(part.values.from ?? 0), to: clockText(part.values.to ?? 0) });
    return say(`gift.rules.${part.key}`, values);
}
