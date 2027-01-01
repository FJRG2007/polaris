/**
 * Self-order: a guest orders from the table's QR, or from the counter's kiosk,
 * and pays at the till. What a round may hold, the basket on the phone, the
 * check made on the server when it arrives, and the state the guest is shown.
 *
 * - A round is small and bounded: at most `MAX_ROUND_LINES` lines,
 *   `MAX_LINE_QUANTITY` of one thing and `MAX_ROUND_UNITS` in all, a short
 *   note per line and an optional name. A table holds at most
 *   `MAX_PENDING_ROUNDS` rounds waiting for a waiter.
 * - The phone sends product ids, quantities, chosen options and notes, never
 *   a price: `checkRound` prices every line from the menu as the table's area
 *   sells it now, and names what is sold out or not on sale, so the phone
 *   takes those off and keeps the rest of the basket.
 * - A product of a kind this screen does not know (a set menu, say) is shown
 *   and never ordered from here: the guest asks the waiter for it.
 *
 * Pure: the phone, the kiosk and the server read the same rules.
 */

import { z } from "zod";
import { chooseModifiers, type ChoiceContext, type ModifierChoiceGroup } from "./modifiers";

export const MAX_ROUND_LINES = 30;
export const MAX_LINE_QUANTITY = 20;
export const MAX_ROUND_UNITS = 60;
export const MAX_PENDING_ROUNDS = 3;
export const NOTE_MAX = 140;
export const NAME_MAX = 40;

/** 18 random bytes, base64url: a table's ordering key nobody guesses. */
export const TABLE_TOKEN = /^[A-Za-z0-9_-]{24}$/;
/** The random id a phone keeps for itself (a UUID, or a kiosk device's id). */
export const PHONE_ID = /^[A-Za-z0-9_-]{16,64}$/;

const uuid = z.string().uuid();

export const guestLineInput = z.object({
    productId: uuid,
    quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
    modifierIds: z.array(z.string().min(1).max(40)).max(20).default([]),
    note: z.string().trim().max(NOTE_MAX).default("")
});
export type GuestLineInput = z.infer<typeof guestLineInput>;

export const guestRoundInput = z
    .object({
        /** Made by the phone: the same round sent twice is stored once. */
        id: uuid,
        name: z.string().trim().max(NAME_MAX).default(""),
        lines: z.array(guestLineInput).min(1).max(MAX_ROUND_LINES)
    })
    .refine((round) => roundUnits(round.lines) <= MAX_ROUND_UNITS, { path: ["lines"] });
export type GuestRoundInput = z.infer<typeof guestRoundInput>;

export const GUEST_CALLS = ["waiter", "bill"] as const;
export type GuestCallKind = (typeof GUEST_CALLS)[number];

/** What the public route takes: a round, or a call for the waiter or the bill. */
export const guestPostInput = z.discriminatedUnion("action", [
    z.object({ action: z.literal("round"), token: z.string().regex(TABLE_TOKEN), phoneId: z.string().regex(PHONE_ID), round: guestRoundInput }),
    z.object({ action: z.literal("call"), token: z.string().regex(TABLE_TOKEN), phoneId: z.string().regex(PHONE_ID), kind: z.enum(GUEST_CALLS) })
]);
export type GuestPostInput = z.infer<typeof guestPostInput>;

export function roundUnits(lines: ReadonlyArray<{ readonly quantity: number }>): number {
    return lines.reduce((sum, l) => sum + l.quantity, 0);
}

/**
 * Whether a guest may add this product from the phone or the kiosk: the one
 * place that decides it (the menu's Add button and the server's check both
 * read it). A product of a kind this screen does not order (a set menu, or a
 * `kind` other than plain) is shown and asked for from the waiter.
 */
export function selfOrderable(product: object): boolean {
    const { kind, setMenu, openPrice } = product as { kind?: unknown; setMenu?: unknown; openPrice?: unknown };
    // A set menu is chosen course by course at the table, with a waiter: not from a phone's basket.
    if (setMenu !== undefined && setMenu !== null) return false;
    // A product priced at sale has its amount typed at the till.
    if (openPrice === true) return false;
    return kind === undefined || kind === null || kind === "" || kind === "plain";
}

// ---------------------------------------------------------------------------
// The basket on the phone.

export interface BasketLine {
    /** The basket's own key for the line (merging and removing). */
    readonly key: string;
    readonly productId: string;
    readonly quantity: number;
    readonly modifierIds: readonly string[];
    readonly note: string;
}

export interface BasketProduct {
    readonly id: string;
    readonly price: number;
    readonly soldOut: boolean;
    readonly groups?: readonly ModifierChoiceGroup[];
}

function sameChoice(a: Omit<BasketLine, "key" | "quantity">, b: Omit<BasketLine, "key" | "quantity">): boolean {
    return a.productId === b.productId && a.note === b.note && [...a.modifierIds].sort().join(",") === [...b.modifierIds].sort().join(",");
}

/**
 * The basket with one more of something: the same dish with the same options
 * and note adds to its line, anything else is a new line. Never past the
 * round's limits: a tap that would go past them changes nothing.
 */
export function addToBasket(basket: readonly BasketLine[], item: Omit<BasketLine, "key">, key: string): BasketLine[] {
    const note = item.note.trim().slice(0, NOTE_MAX);
    const wanted = { ...item, note };
    if (roundUnits(basket) + item.quantity > MAX_ROUND_UNITS) return [...basket];
    const same = basket.find((l) => sameChoice(l, wanted));
    if (same) {
        if (same.quantity + item.quantity > MAX_LINE_QUANTITY) return [...basket];
        return basket.map((l) => (l === same ? { ...l, quantity: l.quantity + item.quantity } : l));
    }
    if (basket.length >= MAX_ROUND_LINES) return [...basket];
    return [...basket, { ...wanted, key }];
}

/** One line's quantity changed; 0 takes it off. Kept inside the limits. */
export function setBasketQuantity(basket: readonly BasketLine[], key: string, quantity: number): BasketLine[] {
    if (quantity <= 0) return basket.filter((l) => l.key !== key);
    const others = roundUnits(basket.filter((l) => l.key !== key));
    const capped = Math.min(quantity, MAX_LINE_QUANTITY, MAX_ROUND_UNITS - others);
    return basket.map((l) => (l.key === key ? { ...l, quantity: Math.max(1, capped) } : l));
}

export function setBasketNote(basket: readonly BasketLine[], key: string, note: string): BasketLine[] {
    return basket.map((l) => (l.key === key ? { ...l, note: note.slice(0, NOTE_MAX) } : l));
}

/** A line's price for one, with its options, as the menu shows it now; null when the dish left the menu. */
export function basketUnit(line: Pick<BasketLine, "productId" | "modifierIds">, products: ReadonlyMap<string, BasketProduct>): number | null {
    const product = products.get(line.productId);
    if (!product) return null;
    // Free picks and repeats priced as the server will; a choice that no longer fits adds up its options.
    const choice = chooseModifiers(product.groups ?? [], line.modifierIds);
    if (choice.ok) return product.price + choice.modifiers.reduce((sum, m) => sum + m.price, 0);
    const options = new Map((product.groups ?? []).flatMap((g) => g.options.map((o) => [o.id, o.price] as const)));
    return product.price + line.modifierIds.reduce((sum, id) => sum + (options.get(id) ?? 0), 0);
}

/** What the basket comes to on the menu as the phone has it; the server's check is what counts. */
export function basketTotal(basket: readonly BasketLine[], products: ReadonlyMap<string, BasketProduct>): number {
    return basket.reduce((sum, l) => sum + (basketUnit(l, products) ?? 0) * l.quantity, 0);
}

/** Lines whose dish is sold out or gone from the menu: the guest takes them off before sending. */
export function unavailableLines(basket: readonly BasketLine[], products: ReadonlyMap<string, BasketProduct>): string[] {
    return basket.filter((l) => products.get(l.productId)?.soldOut !== false).map((l) => l.key);
}

/** The round the phone sends for its basket. */
/**
 * What of the basket the server has not got. A round sent again after a lost
 * answer is the one first stored: what was added to the basket since stays.
 */
export function basketLeft(
    basket: readonly BasketLine[],
    received: ReadonlyArray<{ readonly productId?: string; readonly modifierIds?: readonly string[]; readonly note: string; readonly quantity: number }>
): BasketLine[] {
    // An answer that does not say what it holds (an older server, mid-update) took it all.
    if (received.length === 0 || received.some((line) => !line.productId)) return [];
    const of = (productId: string, modifierIds: readonly string[], note: string) => JSON.stringify([productId, [...modifierIds].sort(), note.trim().slice(0, NOTE_MAX)]);
    const taken = new Map<string, number>();
    for (const line of received) {
        const key = of(line.productId!, line.modifierIds ?? [], line.note);
        taken.set(key, (taken.get(key) ?? 0) + line.quantity);
    }
    return basket.flatMap((line) => {
        const key = of(line.productId, line.modifierIds, line.note);
        const used = Math.min(line.quantity, taken.get(key) ?? 0);
        taken.set(key, (taken.get(key) ?? 0) - used);
        return line.quantity > used ? [{ ...line, quantity: line.quantity - used }] : [];
    });
}

export function roundFromBasket(id: string, name: string, basket: readonly BasketLine[]): GuestRoundInput {
    return {
        id,
        name: name.trim().slice(0, NAME_MAX),
        lines: basket.map((l) => ({ productId: l.productId, quantity: l.quantity, modifierIds: [...l.modifierIds], note: l.note.trim() }))
    };
}

/** The basket after the server named what it could not take: those lines off, the rest kept. */
export function withoutProducts(basket: readonly BasketLine[], productIds: readonly string[]): BasketLine[] {
    const gone = new Set(productIds);
    return basket.filter((l) => !gone.has(l.productId));
}

// ---------------------------------------------------------------------------
// The check on the server.

/** One product as the table's area sells it now (lib/self-order reads the layers). */
export interface CatalogItem {
    readonly id: string;
    readonly name: string;
    /** Cents, the area's price. */
    readonly price: number;
    /** Not sold out ("86") at any layer. */
    readonly available: boolean;
    /** On this area's menu, on this channel, at this hour, and of a kind ordered from here. */
    readonly onSale: boolean;
    readonly groups: readonly ModifierChoiceGroup[];
    /** Options sold out at the venue and their prices where the table is; absent: none, their own prices. */
    readonly context?: ChoiceContext;
}

export interface PricedGuestLine {
    readonly productId: string;
    readonly name: string;
    readonly quantity: number;
    readonly modifierIds: string[];
    readonly modifiers: Array<{ name: string; price: number }>;
    readonly note: string;
    readonly unitPrice: number;
}

export type RoundCheck =
    | { readonly ok: true; readonly lines: PricedGuestLine[]; readonly total: number }
    | {
          readonly ok: false;
          /** Sold out now: the guest takes them off and sends the rest. */
          readonly soldOut: string[];
          /** Not on this menu now (another area's, past its hours, a kind ordered from the waiter). */
          readonly unavailable: string[];
          /** Options that do not fit the dish (a required choice missing): picked again. */
          readonly invalid: string[];
      };

/** Every line of a round checked against the menu, priced from it; or what stops it, by product. */
export function checkRound(lines: readonly GuestLineInput[], catalog: ReadonlyMap<string, CatalogItem>): RoundCheck {
    const soldOut = new Set<string>();
    const unavailable = new Set<string>();
    const invalid = new Set<string>();
    const priced: PricedGuestLine[] = [];
    for (const line of lines) {
        const item = catalog.get(line.productId);
        if (!item || !item.onSale) {
            unavailable.add(line.productId);
            continue;
        }
        if (!item.available) {
            soldOut.add(line.productId);
            continue;
        }
        const choice = chooseModifiers(item.groups, line.modifierIds, item.context);
        if (!choice.ok) {
            invalid.add(line.productId);
            continue;
        }
        priced.push({
            productId: item.id,
            name: item.name,
            quantity: line.quantity,
            modifierIds: [...line.modifierIds],
            modifiers: choice.modifiers,
            note: line.note.trim().slice(0, NOTE_MAX),
            unitPrice: item.price
        });
    }
    if (soldOut.size + unavailable.size + invalid.size > 0) return { ok: false, soldOut: [...soldOut], unavailable: [...unavailable], invalid: [...invalid] };
    const total = priced.reduce((sum, l) => sum + (l.unitPrice + l.modifiers.reduce((s, m) => s + m.price, 0)) * l.quantity, 0);
    return { ok: true, lines: priced, total };
}

/** A stored round's lines, read safely: anything unreadable is left out. */
export const storedLinesSchema = z
    .array(
        z.object({
            id: z.string(),
            productId: z.string(),
            name: z.string(),
            quantity: z.number().int(),
            modifierIds: z.array(z.string()).default([]),
            modifiers: z.array(z.object({ name: z.string(), price: z.number().int() })).default([]),
            note: z.string().default(""),
            unitPrice: z.number().int()
        })
    )
    .catch([]);
export type StoredGuestLine = z.infer<typeof storedLinesSchema>[number];

// ---------------------------------------------------------------------------
// What the guest is shown.

export const GUEST_ROUND_STATES = ["received", "accepted", "kitchen", "ready", "rejected"] as const;
export type GuestRoundState = (typeof GUEST_ROUND_STATES)[number];

/**
 * Where a guest's round is: received (waiting for a waiter), accepted (on the
 * check, not fired yet), in the kitchen, ready (every line made, or taken to
 * the table), or rejected. `lines` are the statuses of the round's own lines
 * on the check; a line taken off (void) does not hold the round back, and a
 * round with none left (or none found) reads as accepted.
 */
export function guestRoundState(status: string, lines: readonly string[]): GuestRoundState {
    if (status === "rejected") return "rejected";
    if (status !== "accepted") return "received";
    const live = lines.filter((s) => s !== "void");
    if (live.length === 0) return "accepted";
    if (live.some((s) => s === "pending")) return "accepted";
    if (live.some((s) => s === "sent")) return "kitchen";
    return "ready";
}

// ---------------------------------------------------------------------------
// What the staff screens send.

export const selfOrderVenueInput = z.object({ venueId: uuid });
export const selfOrderSwitchInput = z.object({ venueId: uuid, enabled: z.boolean().optional(), approval: z.boolean().optional() });
export const tableLinkInput = z.object({ venueId: uuid, tableId: uuid });
export const guestRoundOnly = z.object({ roundId: uuid });
export const rejectGuestRoundInput = z.object({ roundId: uuid, reason: z.string().trim().min(1).max(200) });
export const guestCallOnly = z.object({ callId: uuid });
export const kioskRoundsInput = z.object({ ids: z.array(uuid).max(20) });
