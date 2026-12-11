/**
 * The arithmetic of an order: line totals with their modifiers and discounts,
 * the order's discount, the tax inside each total, the change for a cash
 * payment and an even split of a bill.
 *
 * Every amount is an integer number of cents. Prices include the tax where the
 * venue's country shows them that way (IVA in Spain); where tax is added on top
 * (United States), the tax per rate is worked out on what was charged at that
 * rate and added to the total. Rounding happens once per step, half away from zero,
 * and anything spread over parts (an order discount over its lines, a bill
 * over its diners) uses largest remainders, so the parts always add back up to
 * the whole to the cent.
 *
 * Pure: the server computes every total with this, and the screen shows the
 * same numbers before the server answers.
 */

export interface Discount {
    /** percent: `value` in basis points (1000 = 10 %). amount: `value` in cents. */
    readonly kind: "percent" | "amount";
    readonly value: number;
    readonly reason: string;
}

export interface PricedModifier {
    readonly name: string;
    /** The option's total on one unit of the line: all its picks when it was chosen `count` times. */
    readonly price: number;
    /** The option it was (model/modifiers); absent on lines taken before it was stored. */
    readonly id?: string;
    /** Chosen more than once ("2x Bacon"); absent is once. */
    readonly count?: number;
    /** Units charged when the group's first picks were free; absent is all of them. */
    readonly paid?: number;
    /** A removal ("No onion"). */
    readonly remove?: boolean;
    /** Made at a station of its own, where a line of its own carries it. */
    readonly station?: string;
    /** What was typed for an "Other" option ("Other: extra crispy"). */
    readonly text?: string;
}

export interface PricedLine {
    readonly unitPrice: number;
    readonly quantity: number;
    readonly taxRateBp: number;
    readonly modifiers?: readonly PricedModifier[] | null;
    readonly discount?: Discount | null;
    readonly status?: string;
    /** What a promotion takes off the line (lib/pricing works it out). */
    readonly promoOff?: number | null;
    /** The area surcharge on the whole line, added after every discount. */
    readonly surcharge?: number | null;
}

/** Half away from zero, the way a till rounds. */
export function roundCents(value: number): number {
    return Math.sign(value) * Math.round(Math.abs(value));
}

/** What a discount takes off `gross`: never more than it, never negative. */
export function discountOf(gross: number, discount: Discount | null | undefined): number {
    if (!discount || gross <= 0) return 0;
    const raw =
        discount.kind === "percent"
            ? roundCents((gross * Math.min(Math.max(discount.value, 0), 10_000)) / 10_000)
            : Math.max(0, Math.round(discount.value));
    return Math.min(raw, gross);
}

/** Price of one unit with its modifiers. */
export function unitWithModifiers(line: Pick<PricedLine, "unitPrice" | "modifiers">): number {
    return line.unitPrice + (line.modifiers ?? []).reduce((sum, m) => sum + m.price, 0);
}

export function lineGross(line: PricedLine): number {
    return unitWithModifiers(line) * line.quantity;
}

/** What the line's own discount and its promotion take off, never more than the line. */
export function lineOff(line: PricedLine): number {
    if (line.status === "void") return 0;
    const gross = Math.max(0, lineGross(line));
    const own = discountOf(gross, line.discount);
    return own + Math.min(Math.max(0, Math.round(line.promoOff ?? 0)), gross - own);
}

export function lineSurcharge(line: PricedLine): number {
    return line.status === "void" ? 0 : Math.max(0, Math.round(line.surcharge ?? 0));
}

export function lineTotal(line: PricedLine): number {
    if (line.status === "void") return 0;
    return lineGross(line) - lineOff(line) + lineSurcharge(line);
}

/** Splits `total` into parts proportional to `weights`, adding back to `total`. */
export function allocate(total: number, weights: readonly number[]): number[] {
    const sum = weights.reduce((a, b) => a + b, 0);
    if (sum <= 0 || weights.length === 0) return weights.map(() => 0);
    const exact = weights.map((w) => (total * w) / sum);
    const floors = exact.map((x) => Math.floor(x));
    let left = total - floors.reduce((a, b) => a + b, 0);
    const order = exact
        .map((x, i) => ({ i, rest: x - Math.floor(x) }))
        .sort((a, b) => b.rest - a.rest || a.i - b.i);
    for (const { i } of order) {
        if (left <= 0) break;
        floors[i] = (floors[i] ?? 0) + 1;
        left -= 1;
    }
    return floors;
}

/** `total` cents into `parts` even shares; the first shares carry the odd cents. */
/**
 * What the chosen lines owe of an order's total: the total (after the order's
 * discount) shared over every line by its own total, then summed for the chosen
 * ones. Paying every line one by one adds back up to the total to the cent.
 */
export function itemsDue(lines: ReadonlyArray<PricedLine & { readonly id: string }>, total: number, chosen: ReadonlySet<string>): number {
    const shares = allocate(total, lines.map((l) => lineTotal(l)));
    return lines.reduce((sum, line, i) => sum + (chosen.has(line.id) ? (shares[i] ?? 0) : 0), 0);
}

export function splitEvenly(total: number, parts: number): number[] {
    const n = Math.max(1, Math.floor(parts));
    return allocate(total, Array.from({ length: n }, () => 1));
}

/**
 * An even split read from the check itself, so it holds across payments and
 * devices: of `parts` people sharing `total`, how many have paid already (what
 * was paid, in whole shares) and what the next one pays, which is what is left
 * shared among those still to pay. The last one pays exactly what is left.
 */
export function evenShare(total: number, paid: number, parts: number): { readonly paidShares: number; readonly due: number } {
    const n = Math.max(1, Math.floor(parts));
    const left = Math.max(0, total - paid);
    const paidShares = total > 0 ? Math.min(n - 1, Math.max(0, Math.round((paid * n) / total))) : 0;
    return { paidShares, due: splitEvenly(left, n - paidShares)[0] ?? 0 };
}

export interface TaxShare {
    readonly rateBp: number;
    readonly base: number;
    readonly amount: number;
}

export interface OrderTotals {
    /** Sum of the line totals (after line discounts). */
    readonly subtotal: number;
    /** What the order's own discount takes off. */
    readonly orderDiscount: number;
    /** Every discount, line, promotion and order, together. */
    readonly discounts: number;
    /** What promotions took off (part of `discounts`). */
    readonly promotions: number;
    /** Area surcharges on the lines (part of `subtotal`). */
    readonly surcharges: number;
    /** The service charge, added after the order's discount. */
    readonly service: number;
    readonly total: number;
    /** The tax in `total`, per rate, highest rate first. */
    readonly taxes: readonly TaxShare[];
    /** False when the taxes were added on top of the prices, so `total` is subtotal - discounts + taxes. */
    readonly taxIncluded: boolean;
}

/** Base and tax inside a tax-included amount. */
export function taxInside(amount: number, rateBp: number): { base: number; amount: number } {
    const base = roundCents((amount * 10_000) / (10_000 + rateBp));
    return { base, amount: amount - base };
}

/** Tax on a base that does not include it. */
export function taxOn(base: number, rateBp: number): number {
    return roundCents((base * rateBp) / 10_000);
}

/**
 * The order's totals. `taxIncluded` is the order's own (copied from its venue
 * when it was opened), so changing the venue later never changes an open check.
 */
export function orderTotals(lines: readonly PricedLine[], discount?: Discount | null, taxIncluded = true, serviceBp = 0): OrderTotals {
    const live = lines.filter((line) => line.status !== "void");
    const totals = live.map(lineTotal);
    const subtotal = totals.reduce((a, b) => a + b, 0);
    const orderDiscount = discountOf(subtotal, discount);
    const lineDiscounts = live.reduce((sum, line) => sum + lineOff(line), 0);
    const promotions = live.reduce((sum, line) => sum + (lineOff(line) - discountOf(Math.max(0, lineGross(line)), line.discount)), 0);
    const surcharges = live.reduce((sum, line) => sum + lineSurcharge(line), 0);
    const service = Math.max(0, roundCents(((subtotal - orderDiscount) * Math.min(Math.max(Math.round(serviceBp), 0), 10_000)) / 10_000));
    // The order discount comes off each line in proportion, and the service charge
    // goes on each in proportion, so the tax of each rate is worked out on what was
    // actually charged at that rate.
    const off = allocate(orderDiscount, totals);
    const charged = totals.map((x, i) => x - (off[i] ?? 0));
    const on = allocate(service, charged);
    const byRate = new Map<number, number>();
    live.forEach((line, i) => {
        byRate.set(line.taxRateBp, (byRate.get(line.taxRateBp) ?? 0) + (charged[i] ?? 0) + (on[i] ?? 0));
    });
    const taxes = [...byRate.entries()]
        .filter(([, amount]) => amount !== 0)
        .sort((a, b) => b[0] - a[0])
        .map(([rateBp, amount]) => (taxIncluded ? { rateBp, ...taxInside(amount, rateBp) } : { rateBp, base: amount, amount: taxOn(amount, rateBp) }));
    const added = taxIncluded ? 0 : taxes.reduce((sum, x) => sum + x.amount, 0);
    return {
        subtotal,
        orderDiscount,
        discounts: lineDiscounts + orderDiscount,
        promotions,
        surcharges,
        service,
        total: subtotal - orderDiscount + service + added,
        taxes,
        taxIncluded
    };
}

/** Change to hand back on a cash payment of `due` with `tendered`. */
export function changeDue(due: number, tendered: number): number {
    return Math.max(0, tendered - due);
}

/**
 * The cash rounding of a payment that settles what is left: the cash asked
 * for is `left` rounded to the venue's step, and `rounding` (signed) is what
 * that leaves unpaid (+) or overpaid (-), so amount + rounding = left exactly.
 * Only cash rounds, and only the payment that closes the check.
 */
export function cashSettlement(left: number, step: number): { amount: number; rounding: number } {
    if (step <= 1 || left <= 0) return { amount: left, rounding: 0 };
    const amount = Math.floor((left + step / 2) / step) * step;
    // Less than half a step left is asked for as it is: a payment is never of nothing.
    if (amount <= 0) return { amount: left, rounding: 0 };
    return { amount, rounding: left - amount };
}

/** What is left to pay after `paid`. Never below zero. */
export function remainingDue(total: number, paid: number): number {
    return Math.max(0, total - paid);
}

/**
 * Banknotes and coins a customer is likely to hand over for `due`, for the
 * one-tap buttons beside the cash field (exact, then the next round amounts).
 */
export function quickTenders(due: number): number[] {
    if (due <= 0) return [];
    const steps = [100, 200, 500, 1000, 2000, 5000, 10_000];
    const out = new Set<number>([due]);
    for (const step of steps) {
        const up = Math.ceil(due / step) * step;
        if (up > due) out.add(up);
        if (out.size >= 4) break;
    }
    return [...out].sort((a, b) => a - b);
}

/** Bulk price change: a percent (basis points, may be negative) or fixed cents. */
export interface PriceChange {
    readonly kind: "percent" | "amount";
    readonly value: number;
    /** Round the result to this many cents (5 = to 0.05); 1 = no rounding. */
    readonly roundTo?: number;
}

export function changedPrice(price: number, change: PriceChange): number {
    const raw =
        change.kind === "percent" ? price + roundCents((price * change.value) / 10_000) : price + change.value;
    const step = Math.max(1, Math.floor(change.roundTo ?? 1));
    return Math.max(0, Math.round(raw / step) * step);
}
