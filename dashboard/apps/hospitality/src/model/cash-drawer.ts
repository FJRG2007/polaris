/**
 * The cash drawer and what a payment does: where the drawer is, and for each
 * way to pay whether paying opens it, prints the receipt, and offers a full
 * invoice.
 *
 * Where it is (`mode`), as POS systems set it up (Toast and Square configure
 * the drawer per printer or device, with a "never open" choice; Loyverse and
 * Agora the same):
 * - printer: wired to a ticket printer (RJ11/RJ12), opened with the printer's
 *   pulse. The till printer unless another one is chosen.
 * - standalone: a drawer on an interface of its own (a USB or serial trigger)
 *   the printer layer reaches as a device; it is chosen like a printer and
 *   prints nothing.
 * - manual: opened with its key. Nothing is pulsed; the screen says so.
 * - external: a cash machine or another program owns it. Nothing is pulsed and
 *   nothing is said.
 *
 * Stored as JSON on the venue and read total: anything unreadable falls back
 * to the default, which is what every venue did before this existed - the
 * till printer's drawer, opened by a payment that leaves money in it, a
 * receipt printed for every paid check, no invoice offered.
 *
 * Pure.
 */

import { z } from "zod";

export const DRAWER_MODES = ["printer", "standalone", "manual", "external"] as const;
export type DrawerMode = (typeof DRAWER_MODES)[number];

/** Whether the receipt prints on paying: always, on a tap after paying, or never. */
export const RECEIPT_CHOICES = ["always", "ask", "never"] as const;
export type ReceiptChoice = (typeof RECEIPT_CHOICES)[number];

/** The methods with a row of their own in the settings; a venue tender follows its "stays in the drawer" rule. */
export const DRAWER_METHODS = ["cash", "card", "bizum", "other", "account", "giftCard"] as const;

const methodRule = z.object({
    drawer: z.boolean(),
    receipt: z.enum(RECEIPT_CHOICES),
    /** Offer a full invoice once the check is paid. */
    invoice: z.boolean().default(false)
});
export type MethodRule = z.infer<typeof methodRule>;

const uuid = z.string().uuid();

export const cashDrawerSchema = z.object({
    mode: z.enum(DRAWER_MODES),
    /** The printer or device the drawer answers to; null is the till printer (mode printer only). */
    printerId: uuid.nullable().default(null),
    /** Per method; a missing one takes its default. Keys are methods ("cash", "tender:<id>"). */
    methods: z.record(z.string().max(60), methodRule).default({})
});
export type CashDrawer = z.infer<typeof cashDrawerSchema>;

/** What the settings save: a drawer on its own interface needs its device. */
export const cashDrawerInput = cashDrawerSchema.refine((d) => d.mode !== "standalone" || d.printerId !== null, { path: ["printerId"] });

export const DEFAULT_DRAWER: CashDrawer = { mode: "printer", printerId: null, methods: {} };

/**
 * The rule of one method when the venue set none: the drawer opens for money
 * that stays in it (cash, a tender kept with the cash), and every check
 * prints its receipt.
 */
export function defaultRule(method: string, inDrawer: (method: string) => boolean): MethodRule {
    return { drawer: inDrawer(method), receipt: "always", invoice: false };
}

export function readCashDrawer(raw: unknown): CashDrawer {
    const parsed = cashDrawerSchema.safeParse(raw);
    if (!parsed.success) return DEFAULT_DRAWER;
    // A standalone drawer that lost its device cannot be pulsed: read as wired to the till printer.
    return parsed.data.mode === "standalone" && !parsed.data.printerId ? { ...parsed.data, mode: "printer" } : parsed.data;
}

export function ruleOf(drawer: CashDrawer, method: string, inDrawer: (method: string) => boolean): MethodRule {
    return drawer.methods[method] ?? defaultRule(method, inDrawer);
}

/** What a paid check does, from the methods it was paid with. */
export interface PaymentPlan {
    /** Pulse the drawer. False whenever Polaris does not drive it (manual, external). */
    readonly kick: boolean;
    /** Paid with a method that opens it, on a drawer opened by hand: the screen says to open it. */
    readonly byHand: boolean;
    readonly receipt: ReceiptChoice;
    readonly invoice: boolean;
    /** The printer to pulse, null for the till printer. */
    readonly printerId: string | null;
}

const RECEIPT_RANK: Readonly<Record<ReceiptChoice, number>> = { never: 0, ask: 1, always: 2 };

/**
 * The plan for a check paid with `methods`: the drawer opens if any method
 * opens it (or change was handed back, which comes out of the drawer), the
 * receipt follows the most asking method (one that always prints wins over one
 * that asks), and an invoice is offered when any method offers one. A check
 * closed with nothing to pay (`methods` empty) prints as cash would not: it
 * opens nothing and follows the cash rule for the receipt.
 */
export function paymentPlan(drawer: CashDrawer, methods: readonly string[], change: boolean, inDrawer: (method: string) => boolean): PaymentPlan {
    const rules = (methods.length ? methods : ["cash"]).map((m) => ruleOf(drawer, m, inDrawer));
    const opens = methods.length > 0 && (change || rules.some((r) => r.drawer));
    const receipt = rules.reduce<ReceiptChoice>((best, r) => (RECEIPT_RANK[r.receipt] > RECEIPT_RANK[best] ? r.receipt : best), "never");
    const driven = drawer.mode === "printer" || drawer.mode === "standalone";
    return {
        kick: opens && driven,
        byHand: opens && drawer.mode === "manual",
        receipt,
        invoice: rules.some((r) => r.invoice),
        printerId: driven ? drawer.printerId : null
    };
}

/**
 * Whether the receipt itself should carry the pulse: it prints on the printer
 * the drawer is wired to. Any other way, the drawer gets a pulse of its own.
 */
export function kickWithReceipt(plan: PaymentPlan, tillPrinter: string | null): boolean {
    return plan.kick && plan.receipt === "always" && tillPrinter !== null && (plan.printerId === null || plan.printerId === tillPrinter);
}
