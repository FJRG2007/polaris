/**
 * The till: what should be in the drawer, and the X / Z report of a shift.
 *
 * A cash payment puts `amount + tip` in the drawer (the change handed back is
 * already out of what was tendered). Cash brought in adds, cash taken out
 * subtracts, a drop (notes taken to the safe mid-shift) subtracts too but is
 * counted apart, since it is not spent, and the float the shift opened with is
 * there from the start.
 *
 * A venue tender that sits in the drawer (a meal voucher kept with the cash)
 * counts like cash; one that gives change takes that change out of the drawer
 * even when the tender itself does not stay there. Tips are never sales: they
 * are added to the drawer, listed per method and per person, and shared among
 * the shift's staff at close - as the venue's tip pool says (model/tip-pool).
 *
 * Pure, in cents.
 */

import { taxInside } from "./pricing";
import type { Channel } from "./availability";
import { splitTips, type TipShare } from "./tenders";
import {
    cashAndCard,
    splitPool,
    type PoolMember,
    type TipPool,
    type TipPoolMode
} from "./tip-pool";

/** Whether what a payment or refund with this method moves sits in the drawer. */
export type DrawerTest = (method: string) => boolean;

const cashOnly: DrawerTest = (method) => method === "cash";

/**
 * How recent a cash move must be for recording it to open the drawer. A move
 * queued on a till with no network is stored when it lands, maybe an hour
 * later, and the drawer springing open then, with nobody at it, is the one
 * thing it must not do. Wide enough for a till's clock a little off.
 */
export const DRAWER_KICK_WINDOW_MS = 2 * 60_000;

/** Whether a cash move made at `madeAt` (the till's clock) opens the drawer when it reaches the server at `now`. */
export function kicksDrawerNow(madeAt: number | undefined, now: number): boolean {
    return madeAt !== undefined && Math.abs(now - madeAt) <= DRAWER_KICK_WINDOW_MS;
}

export interface ShiftPayment {
    readonly method: string;
    readonly amount: number;
    readonly tip: number;
    /** Cash rounding the payment settled (signed): sales = payments + rounding. */
    readonly rounding?: number;
    /** Who the tip is for: the waiter on the check, else whoever took the payment. */
    readonly staff?: string;
    /** What was handed over, when more than it paid: the difference went back in cash. */
    readonly tendered?: number;
    /** The driver who collected it at a delivery's door, by name; absent when it was taken here. */
    readonly driver?: string;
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

/** Money given back during the shift (a refund, a check reopened, a payment voided on an open check), per method. */
export interface ShiftRefund {
    /** "refund", "reopen" or "void" (a payment taken back before its check was paid); missing reads as a refund. */
    readonly kind?: string;
    readonly method: string;
    readonly amount: number;
    /** "unconfirmed": taken offline, and the manager's say-so did not check out when it arrived. */
    readonly confirmation?: string;
    /** The tip given back with it. */
    readonly tip?: number;
    /** On a void: the voided payment's cash rounding, who its tip was for, and the driver who collected it. */
    readonly rounding?: number;
    readonly staff?: string;
    readonly driver?: string;
}

/** Change handed back in cash on a payment: what was tendered beyond the amount and its tip. */
function changeOf(p: ShiftPayment): number {
    return Math.max(0, (p.tendered ?? 0) - p.amount - p.tip);
}

export function expectedCash(
    float: number,
    payments: readonly ShiftPayment[],
    moves: readonly ShiftMove[],
    settlements: readonly ShiftSettlement[] = [],
    refunds: readonly ShiftRefund[] = [],
    drawer: DrawerTest = cashOnly
): number {
    // In the drawer: what it paid and its tip (any change already went back out of what was handed over).
    // Not in the drawer but handed over for more (a voucher worth more than the bill): the change left the drawer.
    const sales =
        payments.reduce((sum, p) => sum + (drawer(p.method) ? p.amount + p.tip : -changeOf(p)), 0) +
        settlements.filter((s) => drawer(s.method)).reduce((sum, s) => sum + s.amount, 0);
    const moved = moves.reduce(
        (sum, m) =>
            sum +
            (m.kind === "in" ? m.amount : m.kind === "out" || m.kind === "drop" ? -m.amount : 0),
        0
    );
    // Cash given back left the drawer, with any tip given back.
    const back = refunds
        .filter((r) => drawer(r.method))
        .reduce((sum, r) => sum + r.amount + (r.tip ?? 0), 0);
    return float + sales + moved - back;
}

/** Counted minus expected: positive is money over, negative is money short. */
export function countDifference(counted: number, expected: number): number {
    return counted - expected;
}

/** Euro notes and coins, largest first, for counting the drawer by piece. */
export const EUR_DENOMINATIONS = [
    50_000, 20_000, 10_000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1
] as const;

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
    readonly lines: ReadonlyArray<{
        name: string;
        quantity: number;
        total: number;
        taxRateBp: number;
    }>;
    /** The order's own tax rows (as its ticket shows them): summed as they are, so the Z adds up to its tickets. */
    readonly taxes?: ReadonlyArray<{ rateBp: number; base: number; amount: number }>;
    /** Where it was eaten; absent reads as dine-in. */
    readonly channel?: Channel;
    /** A delivery's fee on the check (part of `total`). */
    readonly deliveryFee?: number;
}

/** What each driver collected at the door this shift: the cash is theirs to hand to the drawer. */
export interface DriverTakings {
    readonly name: string;
    readonly deliveries: number;
    /** Cash collected, tips included: what they owe the drawer. */
    readonly cash: number;
    /** Taken by card at the door: nothing to hand over, listed so the count adds up. */
    readonly card: number;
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
    /** The tips per method they were paid with (not in the sales by method). */
    readonly tipsByMethod: ReadonlyArray<{ method: string; amount: number }>;
    /** Tips given back with refunds this shift. */
    readonly tipsRefunded: number;
    /** The tips paid in cash, and every other way (card, Bizum, a tender). */
    readonly tipsCash: number;
    readonly tipsCard: number;
    /**
     * What the staff take home: the tips less those given back, shared among
     * the people who worked the shift - by hours when every one was clocked
     * in, else in equal parts. The shares add up to the amount exactly.
     */
    readonly tipSplit: TipSplit;
    /** Sales per paid check, and per guest when covers were taken; 0 with none. */
    readonly averageCheck: number;
    readonly averageCover: number;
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
    /** Gift cards sold and topped up this shift, per method: money in, not sales (the sale is the check a card pays). */
    readonly giftSales: ReadonlyArray<{ method: string; amount: number }>;
    /** Money given back this shift, per method (also for checks paid in an earlier shift). */
    readonly refunds: ReadonlyArray<{ method: string; amount: number; count: number }>;
    readonly refunded: number;
    /**
     * Payments voided on a check still open: the money went back the way it came and
     * the check was charged again, so the sales are untouched; the drawer and each
     * method's expected total count it. Missing on an older report.
     */
    readonly voidedPayments?: { readonly count: number; readonly amount: number };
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
    /** Paid checks per channel (dine-in, takeaway, delivery), in that order, only the ones with sales. */
    readonly channels: ReadonlyArray<{ channel: Channel; orders: number; sales: number }>;
    /** Delivery fees charged on the shift's paid checks (part of `sales`). */
    readonly deliveryFees: number;
    /** Per driver, what they collected at the door; their cash is in `expected` and is theirs to hand over. */
    readonly drivers: readonly DriverTakings[];
    /**
     * What each way to pay outside the drawer should add up to (a card
     * terminal's batch, Bizum's statement), to count against at the close.
     * Missing on a report from before per-method counts.
     */
    readonly methodsExpected?: readonly MethodExpected[];
    /** The shift's voids, refunds, comps and discounts per kind (model/void-log). Missing on an older report. */
    readonly voids?: ReadonlyArray<{
        readonly kind: string;
        readonly count: number;
        readonly amount: number;
        readonly unknown: number;
    }>;
}

/** One way to pay outside the drawer, with what it took this shift. */
export interface MethodExpected {
    readonly method: string;
    readonly expected: number;
}

/**
 * Methods that bring no money of their own to count: a check charged to a tab
 * (the money comes when it is settled), a gift card spent (the money came when
 * it was sold).
 */
const NOT_COUNTED = new Set(["account", "giftCard"]);

/**
 * Per method outside the drawer, what the shift took: its payments with their
 * tips, the tabs settled and the gift cards sold that way, less what went back
 * that way with its tip. What a card terminal's end-of-day batch should show.
 * Methods in the drawer are the cash count's, and are left out.
 */
export function methodTakings(input: {
    payments: readonly ShiftPayment[];
    settlements?: readonly ShiftSettlement[];
    giftSales?: readonly ShiftSettlement[];
    refunds?: readonly ShiftRefund[];
    drawer?: DrawerTest;
}): MethodExpected[] {
    const drawer = input.drawer ?? cashOnly;
    const sums = new Map<string, number>();
    const add = (method: string, amount: number) => {
        if (drawer(method) || NOT_COUNTED.has(method)) return;
        sums.set(method, (sums.get(method) ?? 0) + amount);
    };
    for (const p of input.payments) add(p.method, p.amount + p.tip);
    for (const s of input.settlements ?? []) add(s.method, s.amount);
    for (const s of input.giftSales ?? []) add(s.method, s.amount);
    for (const r of input.refunds ?? []) add(r.method, -(r.amount + (r.tip ?? 0)));
    return [...sums.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([method, expected]) => ({ method, expected }));
}

/** One method's count at the close: what it should be, what was counted, and the difference (counted - expected). */
export interface MethodCount {
    readonly method: string;
    readonly expected: number;
    readonly counted: number;
    readonly difference: number;
}

/**
 * The per-method counts of a close: every expected method, and any counted
 * one nobody expected (a payment taken on the terminal and never entered).
 * A method left uncounted is not in `counted` and is not compared.
 */
export function methodCounts(
    expected: readonly MethodExpected[],
    counted: Readonly<Record<string, number>>
): MethodCount[] {
    const want = new Map(expected.map((m) => [m.method, m.expected]));
    const methods = [...new Set([...want.keys(), ...Object.keys(counted)])]
        .filter((m) => counted[m] !== undefined)
        .sort();
    return methods.map((method) => {
        const e = want.get(method) ?? 0;
        const c = counted[method]!;
        return { method, expected: e, counted: c, difference: countDifference(c, e) };
    });
}

/** Stored per-method counts read total: only whole cents under a method name. */
export function readCounts(raw: unknown): Record<string, number> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(
        Object.entries(raw).filter(
            (e): e is [string, number] => Number.isSafeInteger(e[1]) && e[0].length <= 60
        )
    );
}

const CHANNEL_ORDER: readonly Channel[] = ["dineIn", "takeaway", "delivery"];

/** Paid checks per channel, dine-in first. */
export function channelSales(orders: readonly ReportOrder[]): ShiftReport["channels"] {
    const by = new Map<Channel, { orders: number; sales: number }>();
    for (const o of orders) {
        if (o.status !== "paid") continue;
        const channel = o.channel ?? "dineIn";
        const row = by.get(channel) ?? { orders: 0, sales: 0 };
        row.orders += 1;
        row.sales += o.total;
        by.set(channel, row);
    }
    return CHANNEL_ORDER.flatMap((channel) =>
        by.has(channel) ? [{ channel, ...by.get(channel)! }] : []
    );
}

/** What each driver collected, largest cash first: the cash expected from each at the close. */
export function driverTakings(
    payments: readonly ShiftPayment[],
    drawer: DrawerTest = cashOnly,
    voids: readonly ShiftRefund[] = []
): DriverTakings[] {
    const by = new Map<string, { deliveries: number; cash: number; card: number }>();
    const take = (
        p: { driver?: string; method: string; amount: number; tip?: number },
        n: number
    ) => {
        const name = p.driver?.trim();
        if (!name) return;
        const row = by.get(name) ?? { deliveries: 0, cash: 0, card: 0 };
        row.deliveries += n;
        if (drawer(p.method)) row.cash += n * (p.amount + (p.tip ?? 0));
        else row.card += n * (p.amount + (p.tip ?? 0));
        by.set(name, row);
    };
    for (const p of payments) take(p, 1);
    for (const v of voids) take(v, -1);
    return [...by.entries()]
        .filter(([, row]) => row.deliveries > 0 || row.cash !== 0 || row.card !== 0)
        .map(([name, row]) => ({ name, ...row }))
        .sort((a, b) => b.cash - a.cash || a.name.localeCompare(b.name));
}

/**
 * What the staff take home of a shift's tips. `rule` is the venue's pool
 * ("none": nothing pooled, the even share among the people named on the
 * payments the Z always suggested); `mode` is what it was worked out by.
 */
export interface TipSplit {
    readonly amount: number;
    readonly mode: "hours" | "equal" | "points";
    /** Missing on a report from before pools were a setting: "none". */
    readonly rule?: TipPoolMode;
    /** The rule asked for hours or points and the split fell back to equal shares. */
    readonly fellBack?: boolean;
    readonly shares: readonly TipShare[];
}

/**
 * One shift's report. The same function draws the X (any time, nothing
 * closes) and the Z (at close, with the count beside it).
 */
function mergeTaxes(
    exact: Map<number, { base: number; amount: number }>,
    estimated: ReadonlyArray<{ rateBp: number; base: number; amount: number }>
) {
    const all = new Map(exact);
    for (const x of estimated) {
        const row = all.get(x.rateBp) ?? { base: 0, amount: 0 };
        all.set(x.rateBp, { base: row.base + x.base, amount: row.amount + x.amount });
    }
    return [...all.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([rateBp, row]) => ({ rateBp, ...row }));
}

export function shiftReport(input: {
    float: number;
    orders: readonly ReportOrder[];
    payments: readonly ShiftPayment[];
    moves: readonly ShiftMove[];
    settlements?: readonly ShiftSettlement[];
    /** Gift cards sold or topped up this shift (lib/gift-cards shiftGiftSales). */
    giftSales?: readonly ShiftSettlement[];
    refunds?: readonly ShiftRefund[];
    offlineRefused?: number;
    /** Which methods sit in the drawer: cash alone unless the venue has tenders that do. */
    drawer?: DrawerTest;
    /** Who worked the shift (minutes clocked in, when known); else the people named on its payments. */
    staff?: ReadonlyArray<{ name: string; minutes?: number }>;
    /**
     * The venue's tip pool and who worked the shift (with their role, and their
     * minutes when clocked in). Missing, or "none": the split as it always was.
     */
    pool?: { rule: TipPool; members: readonly PoolMember[] };
}): ShiftReport {
    const settlements = input.settlements ?? [];
    const every = input.refunds ?? [];
    // A void takes a payment back before its check was paid: it is not money given back on a sale.
    const voids = every.filter((r) => r.kind === "void");
    const refunds = every.filter((r) => r.kind !== "void");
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
    // Taken that way, net of what was voided that way.
    for (const v of voids) {
        const row = methods.get(v.method) ?? { amount: 0, count: 0 };
        row.amount -= v.amount;
        row.count = Math.max(0, row.count - 1);
        methods.set(v.method, row);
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
            if (!order.taxes)
                rates.set(line.taxRateBp, (rates.get(line.taxRateBp) ?? 0) + line.total * factor);
            const row = products.get(line.name) ?? { quantity: 0, total: 0 };
            row.quantity += line.quantity;
            row.total += line.total;
            products.set(line.name, row);
        }
    }
    const cashIn = input.moves.filter((m) => m.kind === "in").reduce((s, m) => s + m.amount, 0);
    const cashOut = input.moves.filter((m) => m.kind === "out").reduce((s, m) => s + m.amount, 0);
    const sales = paid.reduce((s, o) => s + o.total, 0);
    // Every payment taken, and each one voided taken back out (n = -1).
    const signed = [
        ...input.payments.map((p) => ({
            method: p.method,
            tip: p.tip,
            rounding: p.rounding ?? 0,
            staff: p.staff,
            n: 1
        })),
        ...voids.map((v) => ({
            method: v.method,
            tip: v.tip ?? 0,
            rounding: v.rounding ?? 0,
            staff: v.staff,
            n: -1
        }))
    ];
    const tipped = new Map<string, { amount: number; count: number }>();
    for (const p of signed) {
        if (p.tip <= 0) continue;
        const name = p.staff?.trim() ?? "";
        const row = tipped.get(name) ?? { amount: 0, count: 0 };
        row.amount += p.n * p.tip;
        row.count += p.n;
        tipped.set(name, row);
    }
    const dropped = input.moves.filter((m) => m.kind === "drop");
    const tips = signed.reduce((s, p) => s + p.n * p.tip, 0);
    const tipsRefunded = refunds.reduce((s, r) => s + (r.tip ?? 0), 0);
    const tipMethods = new Map<string, number>();
    for (const p of signed)
        if (p.tip > 0) tipMethods.set(p.method, (tipMethods.get(p.method) ?? 0) + p.n * p.tip);
    const named = [
        ...new Set(input.payments.map((p) => p.staff?.trim() ?? "").filter((n) => n !== ""))
    ].map((name) => ({ name }));
    const people = (input.staff ?? named).filter((p) => p.name.trim() !== "");
    const tipPool = Math.max(0, tips - tipsRefunded);
    const tipSplit = ((): TipSplit => {
        const rule = input.pool?.rule;
        if (!rule || rule.mode === "none")
            return {
                amount: tipPool,
                rule: "none",
                ...splitTips(
                    tipPool,
                    [...people].sort((a, b) => a.name.localeCompare(b.name))
                )
            };
        // Nobody matched a profile: the people named on the payments share it, by the same rule.
        const members = input.pool!.members.length > 0 ? input.pool!.members : people;
        const split = splitPool(tipPool, members, rule);
        return {
            amount: tipPool,
            mode: split.basis,
            rule: rule.mode,
            fellBack: split.fellBack,
            shares: split.shares
        };
    })();
    const tipKinds = cashAndCard(signed.map((p) => ({ method: p.method, tip: p.n * p.tip })));
    const covers = paid.reduce((s, o) => s + o.covers, 0);
    return {
        orders: paid.length,
        voided: input.orders.filter((o) => o.status === "void").length,
        covers,
        sales,
        discounts: paid.reduce((s, o) => s + o.discounts, 0),
        promotions: paid.reduce((s, o) => s + (o.promotions ?? 0), 0),
        service: paid.reduce((s, o) => s + (o.service ?? 0), 0),
        tips,
        tipsByMethod: [...tipMethods.entries()]
            .filter(([, amount]) => amount !== 0)
            .map(([method, amount]) => ({ method, amount })),
        tipsRefunded,
        tipsCash: tipKinds.cash,
        tipsCard: tipKinds.card,
        tipSplit,
        averageCheck: paid.length > 0 ? Math.round(sales / paid.length) : 0,
        averageCover: covers > 0 ? Math.round(sales / covers) : 0,
        tipsBy: [...tipped.entries()]
            .filter(([, row]) => row.count > 0 || row.amount !== 0)
            .map(([name, row]) => ({ name, ...row }))
            .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)),
        rounding: signed.reduce((s, p) => s + p.n * p.rounding, 0),
        byMethod: [...methods.entries()].map(([method, row]) => ({ method, ...row })),
        taxes: mergeTaxes(
            exact,
            [...rates.entries()].map(([rateBp, amount]) => ({
                rateBp,
                ...taxInside(Math.round(amount), rateBp)
            }))
        ),
        products: [...products.entries()]
            .map(([name, row]) => ({ name, ...row }))
            .sort((a, b) => b.total - a.total),
        cashIn,
        cashOut,
        drops: { count: dropped.length, amount: dropped.reduce((s, m) => s + m.amount, 0) },
        settled: [...settled.entries()].map(([method, amount]) => ({ method, amount })),
        giftSales: input.giftSales ?? [],
        refunds: [...back.entries()].map(([method, row]) => ({ method, ...row })),
        refunded,
        voidedPayments: {
            count: voids.length,
            amount: voids.reduce((s, v) => s + v.amount + (v.tip ?? 0), 0)
        },
        net: sales - refunded,
        unconfirmed: refunds
            .filter((r) => r.confirmation === "unconfirmed")
            .reduce((u, r) => ({ count: u.count + 1, amount: u.amount + r.amount }), {
                count: 0,
                amount: 0
            }),
        offlineRefused: input.offlineRefused ?? 0,
        walkouts: {
            count: walkouts.length,
            lost: walkouts.reduce((s, o) => s + Math.max(0, o.total - (o.paid ?? 0)), 0)
        },
        expected: expectedCash(
            input.float,
            input.payments,
            input.moves,
            [...settlements, ...(input.giftSales ?? [])],
            every,
            input.drawer
        ),
        channels: channelSales(input.orders),
        deliveryFees: paid.reduce((s, o) => s + (o.deliveryFee ?? 0), 0),
        drivers: driverTakings(input.payments, input.drawer, voids)
    };
}

/** The message that says how a split was worked out (a `till.*` key). */
export function splitBasisKey(
    split: Pick<TipSplit, "mode" | "fellBack">
): "till.tipSplitHours" | "till.tipSplitEqual" | "till.tipSplitPoints" | "till.tipSplitFellBack" {
    if (split.fellBack) return "till.tipSplitFellBack";
    return split.mode === "hours"
        ? "till.tipSplitHours"
        : split.mode === "points"
          ? "till.tipSplitPoints"
          : "till.tipSplitEqual";
}
