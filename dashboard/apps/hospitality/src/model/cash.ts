/**
 * The till: what should be in the drawer, and the X / Z report of a shift.
 *
 * A cash payment puts `amount + tip` in the drawer (the change handed back is
 * already out of what was tendered). Cash brought in adds, cash taken out
 * subtracts, a drop (notes taken to the safe mid-shift) subtracts too but is
 * counted apart, since it is not spent, and the float the shift opened with is
 * there from the start.
 *
 * Pure, in cents.
 */

import { taxInside } from "./pricing";

export interface ShiftPayment {
    readonly method: string;
    readonly amount: number;
    readonly tip: number;
    /** Cash rounding the payment settled (signed): sales = payments + rounding. */
    readonly rounding?: number;
    /** Who the tip is for: the waiter on the check, else whoever took the payment. */
    readonly staff?: string;
}

export interface ShiftMove {
    readonly kind: "in" | "out" | "drop" | string;
    readonly amount: number;
}

/** Money paid against a customer's tab during the shift. */
export interface ShiftSettlement {
    readonly method: string;
    readonly amount: number;
}

/** Money given back during the shift (a refund, or a check reopened), per method. */
export interface ShiftRefund {
    readonly method: string;
    readonly amount: number;
    /** "unconfirmed": taken offline, and the manager's say-so did not check out when it arrived. */
    readonly confirmation?: string;
}

export function expectedCash(
    float: number,
    payments: readonly ShiftPayment[],
    moves: readonly ShiftMove[],
    settlements: readonly ShiftSettlement[] = [],
    refunds: readonly ShiftRefund[] = []
): number {
    const sales = payments.filter((p) => p.method === "cash").reduce((sum, p) => sum + p.amount + p.tip, 0)
        + settlements.filter((s) => s.method === "cash").reduce((sum, s) => sum + s.amount, 0);
    const moved = moves.reduce((sum, m) => sum + (m.kind === "in" ? m.amount : m.kind === "out" || m.kind === "drop" ? -m.amount : 0), 0);
    // Cash given back left the drawer.
    const back = refunds.filter((r) => r.method === "cash").reduce((sum, r) => sum + r.amount, 0);
    return float + sales + moved - back;
}

/** Counted minus expected: positive is money over, negative is money short. */
export function countDifference(counted: number, expected: number): number {
    return counted - expected;
}

/** Euro notes and coins, largest first, for counting the drawer by piece. */
export const EUR_DENOMINATIONS = [50_000, 20_000, 10_000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

/** The value of a count given as `{ denomination: pieces }`. */
export function countValue(pieces: Readonly<Record<string, number>>): number {
    return Object.entries(pieces).reduce((sum, [value, count]) => {
        const v = Number(value);
        const n = Math.max(0, Math.floor(count));
        return Number.isFinite(v) ? sum + v * n : sum;
    }, 0);
}

export interface ReportOrder {
    readonly total: number;
    readonly discounts: number;
    /** What offers took off (part of `discounts`). */
    readonly promotions?: number;
    /** The service charge on the check (part of `total`). */
    readonly service?: number;
    readonly covers: number;
    readonly status: string;
    /** What was paid on it (a walk-out: the part collected before they left). */
    readonly paid?: number;
    readonly lines: ReadonlyArray<{ name: string; quantity: number; total: number; taxRateBp: number }>;
    /** The order's own tax rows (as its ticket shows them): summed as they are, so the Z adds up to its tickets. */
    readonly taxes?: ReadonlyArray<{ rateBp: number; base: number; amount: number }>;
}

export interface ShiftReport {
    readonly orders: number;
    readonly voided: number;
    readonly covers: number;
    readonly sales: number;
    readonly discounts: number;
    /** What offers took off: part of `discounts`, shown on its own line. */
    readonly promotions: number;
    /** The service charge collected: part of `sales`. */
    readonly service: number;
    readonly tips: number;
    /** The tips per person, largest first (a tip with nobody named is under ""). */
    readonly tipsBy: ReadonlyArray<{ name: string; amount: number; count: number }>;
    /** Cash rounding given (negative) or taken (positive) on the shift's checks. */
    readonly rounding: number;
    readonly byMethod: ReadonlyArray<{ method: string; amount: number; count: number }>;
    readonly taxes: ReadonlyArray<{ rateBp: number; base: number; amount: number }>;
    readonly products: ReadonlyArray<{ name: string; quantity: number; total: number }>;
    readonly cashIn: number;
    readonly cashOut: number;
    /** Notes taken from the drawer to the safe during the shift: out of the drawer, not spent. */
    readonly drops: { count: number; amount: number };
    /** Tabs paid off this shift, per method (not sales: the sale was the check charged to the tab). */
    readonly settled: ReadonlyArray<{ method: string; amount: number }>;
    /** Money given back this shift, per method (also for checks paid in an earlier shift). */
    readonly refunds: ReadonlyArray<{ method: string; amount: number; count: number }>;
    readonly refunded: number;
    /** Sales less what was given back. */
    readonly net: number;
    /** Tables that left without paying: how many, and what was not collected. */
    readonly walkouts: { count: number; lost: number };
    /**
     * Refunds and reopens taken offline that no manager's PIN confirmed: in the
     * cash above (the money left the drawer), listed here for a manager to look at.
     */
    readonly unconfirmed: { count: number; amount: number };
    /** Steps taken offline that the server refused outright (already refunded elsewhere, say). */
    readonly offlineRefused: number;
    readonly expected: number;
}

/**
 * One shift's report. The same function draws the X (any time, nothing
 * closes) and the Z (at close, with the count beside it).
 */
function mergeTaxes(exact: Map<number, { base: number; amount: number }>, estimated: ReadonlyArray<{ rateBp: number; base: number; amount: number }>) {
    const all = new Map(exact);
    for (const x of estimated) {
        const row = all.get(x.rateBp) ?? { base: 0, amount: 0 };
        all.set(x.rateBp, { base: row.base + x.base, amount: row.amount + x.amount });
    }
    return [...all.entries()].sort((a, b) => b[0] - a[0]).map(([rateBp, row]) => ({ rateBp, ...row }));
}

export function shiftReport(input: {
    float: number;
    orders: readonly ReportOrder[];
    payments: readonly ShiftPayment[];
    moves: readonly ShiftMove[];
    settlements?: readonly ShiftSettlement[];
    refunds?: readonly ShiftRefund[];
    offlineRefused?: number;
}): ShiftReport {
    const settlements = input.settlements ?? [];
    const refunds = input.refunds ?? [];
    const back = new Map<string, { amount: number; count: number }>();
    for (const r of refunds) {
        const row = back.get(r.method) ?? { amount: 0, count: 0 };
        row.amount += r.amount;
        row.count += 1;
        back.set(r.method, row);
    }
    const refunded = refunds.reduce((s, r) => s + r.amount, 0);
    const walkouts = input.orders.filter((o) => o.status === "walkout");
    const settled = new Map<string, number>();
    for (const s of settlements) settled.set(s.method, (settled.get(s.method) ?? 0) + s.amount);
    const paid = input.orders.filter((o) => o.status === "paid");
    const methods = new Map<string, { amount: number; count: number }>();
    for (const p of input.payments) {
        const row = methods.get(p.method) ?? { amount: 0, count: 0 };
        row.amount += p.amount;
        row.count += 1;
        methods.set(p.method, row);
    }
    const rates = new Map<number, number>();
    const exact = new Map<number, { base: number; amount: number }>();
    const products = new Map<string, { quantity: number; total: number }>();
    for (const order of paid) {
        // The order's own discount is spread over its lines by their totals,
        // the same way the ticket's tax rows were worked out.
        const lineSum = order.lines.reduce((s, l) => s + l.total, 0);
        const factor = lineSum > 0 ? order.total / lineSum : 0;
        for (const tax of order.taxes ?? []) {
            const row = exact.get(tax.rateBp) ?? { base: 0, amount: 0 };
            exact.set(tax.rateBp, { base: row.base + tax.base, amount: row.amount + tax.amount });
        }
        for (const line of order.lines) {
            if (!order.taxes) rates.set(line.taxRateBp, (rates.get(line.taxRateBp) ?? 0) + line.total * factor);
            const row = products.get(line.name) ?? { quantity: 0, total: 0 };
            row.quantity += line.quantity;
            row.total += line.total;
            products.set(line.name, row);
        }
    }
    const cashIn = input.moves.filter((m) => m.kind === "in").reduce((s, m) => s + m.amount, 0);
    const cashOut = input.moves.filter((m) => m.kind === "out").reduce((s, m) => s + m.amount, 0);
    const sales = paid.reduce((s, o) => s + o.total, 0);
    const tipped = new Map<string, { amount: number; count: number }>();
    for (const p of input.payments) {
        if (p.tip <= 0) continue;
        const name = p.staff?.trim() ?? "";
        const row = tipped.get(name) ?? { amount: 0, count: 0 };
        row.amount += p.tip;
        row.count += 1;
        tipped.set(name, row);
    }
    const dropped = input.moves.filter((m) => m.kind === "drop");
    return {
        orders: paid.length,
        voided: input.orders.filter((o) => o.status === "void").length,
        covers: paid.reduce((s, o) => s + o.covers, 0),
        sales,
        discounts: paid.reduce((s, o) => s + o.discounts, 0),
        promotions: paid.reduce((s, o) => s + (o.promotions ?? 0), 0),
        service: paid.reduce((s, o) => s + (o.service ?? 0), 0),
        tips: input.payments.reduce((s, p) => s + p.tip, 0),
        tipsBy: [...tipped.entries()].map(([name, row]) => ({ name, ...row })).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)),
        rounding: input.payments.reduce((s, p) => s + (p.rounding ?? 0), 0),
        byMethod: [...methods.entries()].map(([method, row]) => ({ method, ...row })),
        taxes: mergeTaxes(
            exact,
            [...rates.entries()].map(([rateBp, amount]) => ({ rateBp, ...taxInside(Math.round(amount), rateBp) }))
        ),
        products: [...products.entries()]
            .map(([name, row]) => ({ name, ...row }))
            .sort((a, b) => b.total - a.total),
        cashIn,
        cashOut,
        drops: { count: dropped.length, amount: dropped.reduce((s, m) => s + m.amount, 0) },
        settled: [...settled.entries()].map(([method, amount]) => ({ method, amount })),
        refunds: [...back.entries()].map(([method, row]) => ({ method, ...row })),
        refunded,
        net: sales - refunded,
        unconfirmed: refunds.filter((r) => r.confirmation === "unconfirmed").reduce((u, r) => ({ count: u.count + 1, amount: u.amount + r.amount }), { count: 0, amount: 0 }),
        offlineRefused: input.offlineRefused ?? 0,
        walkouts: { count: walkouts.length, lost: walkouts.reduce((s, o) => s + Math.max(0, o.total - (o.paid ?? 0)), 0) },
        expected: expectedCash(input.float, input.payments, input.moves, settlements, refunds)
    };
}
