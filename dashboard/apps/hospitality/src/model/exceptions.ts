/**
 * The exceptions report: per person, what loss prevention looks at in a
 * restaurant (voids after the kitchen had it, items removed before sending,
 * voided checks, discounts, refunds, reopened checks, walk-outs, no-sale
 * drawer opens, transferred checks, offline steps nobody confirmed, and the
 * drawer's count against what was expected), with what each person sent to
 * the kitchen set against what was charged for it.
 *
 * Nobody is judged against a fixed number: a person is flagged when their
 * rate of one kind is `outlierFactor` times the venue's own over a longer
 * baseline, and only past `outlierMinimum` of it, which is how exception
 * reporting tools (Toast's void and discount reports, Square's, Lightspeed's)
 * are read by the people who run a venue.
 *
 * Pure, shared by the server (which builds and alerts) and the screen.
 */

import type { LossPrevention } from "./loss-prevention";

export const EXCEPTION_KINDS = ["voidAfterSend", "removedBeforeSend", "voidedCheck", "discount", "refund", "reopen", "walkout", "noSale", "transfer", "unconfirmed"] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];
export type ExceptionFlag = ExceptionKind | "gap" | "variance";

/** The audit kinds the report reads, so the query asks for nothing else. */
export const EXCEPTION_EVENT_KINDS = ["line.remove", "order.void", "order.discount", "order.refund", "order.reopen", "order.walkout", "drawer.nosale", "order.handover", "order.move", "approval.unconfirmed"] as const;

export interface ExceptionEvent {
    readonly kind: string;
    readonly actorName: string;
    readonly orderId: string | null;
    readonly payload: unknown;
}

/** A check closed in the period: who it belongs to, what reached the kitchen and what was charged. */
export interface CheckFact {
    readonly id: string;
    readonly waiter: string;
    /** Lines sent to a station, at their price before discounts, voided or not. */
    readonly served: number;
    /** What the check was paid (a void check: nothing). */
    readonly charged: number;
}

export interface ShiftFact {
    readonly closedBy: string;
    readonly counted: number | null;
    readonly expected: number | null;
}

export interface PersonRow {
    readonly name: string;
    readonly checks: number;
    readonly served: number;
    readonly charged: number;
    /** Served but not charged for: voids, comps, discounts, walk-outs. */
    readonly gap: number;
    readonly counts: Readonly<Record<ExceptionKind, number>>;
    readonly amounts: Readonly<Record<ExceptionKind, number>>;
    /** Counted minus expected over the shifts this person closed; null when they closed none. */
    readonly variance: number | null;
    readonly flags: readonly ExceptionFlag[];
}

export interface ExceptionsReport {
    readonly people: readonly PersonRow[];
    readonly flagged: number;
}

/** What the venue's own rates are measured on. */
export interface Baseline {
    readonly checks: number;
    readonly served: number;
    readonly gap: number;
    readonly counts: Readonly<Record<ExceptionKind, number>>;
}

const zero = (): Record<ExceptionKind, number> => Object.fromEntries(EXCEPTION_KINDS.map((k) => [k, 0])) as Record<ExceptionKind, number>;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const int = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0);

/** A line's price as the kitchen had it: unit price and modifiers, times the quantity. */
function linePrice(raw: unknown): number {
    const line = record(raw);
    const modifiers = Array.isArray(line.modifiers) ? line.modifiers.reduce((s: number, m) => s + int(record(m).price), 0) : 0;
    return (int(line.unitPrice) + modifiers) * Math.max(1, int(line.quantity));
}

/** What one audit event is, for the report; null when it is not an exception. */
export function classify(event: ExceptionEvent): { readonly kind: ExceptionKind; readonly amount: number } | null {
    const p = record(event.payload);
    switch (event.kind) {
        case "line.remove": {
            const line = record(p.line);
            return { kind: line.status === "pending" ? "removedBeforeSend" : "voidAfterSend", amount: linePrice(line) };
        }
        case "order.void":
            return int(p.fired) > 0 ? { kind: "voidedCheck", amount: 0 } : null;
        case "order.discount":
            return p.discount ? { kind: "discount", amount: 0 } : null;
        case "order.refund":
            return { kind: "refund", amount: int(p.amount) };
        case "order.reopen":
            return { kind: "reopen", amount: Array.isArray(p.refunded) ? p.refunded.reduce((s: number, r) => s + int(record(r).amount), 0) : 0 };
        case "order.walkout":
            return { kind: "walkout", amount: int(p.lost) };
        case "drawer.nosale":
            return { kind: "noSale", amount: 0 };
        case "order.handover":
            return { kind: "transfer", amount: 0 };
        case "order.move":
            return p.mergedInto ? { kind: "transfer", amount: 0 } : null;
        case "approval.unconfirmed":
            return { kind: "unconfirmed", amount: int(p.amount) };
        default:
            return null;
    }
}

interface Tally {
    checks: number;
    served: number;
    charged: number;
    counts: Record<ExceptionKind, number>;
    amounts: Record<ExceptionKind, number>;
    variance: number | null;
}

function tally(events: readonly ExceptionEvent[], checks: readonly CheckFact[], shifts: readonly ShiftFact[]): Map<string, Tally> {
    const people = new Map<string, Tally>();
    const of = (name: string): Tally => {
        const key = name.trim() || "-";
        let row = people.get(key);
        if (!row) people.set(key, (row = { checks: 0, served: 0, charged: 0, counts: zero(), amounts: zero(), variance: null }));
        return row;
    };
    const waiterOf = new Map(checks.map((c) => [c.id, c.waiter]));
    for (const check of checks) {
        const row = of(check.waiter);
        row.checks += 1;
        row.served += check.served;
        row.charged += check.charged;
    }
    for (const event of events) {
        const found = classify(event);
        if (!found) continue;
        // A check's exceptions belong to whoever's check it is; the drawer's to whoever opened it.
        const row = of((event.orderId && waiterOf.get(event.orderId)) || event.actorName);
        row.counts[found.kind] += 1;
        row.amounts[found.kind] += found.amount;
    }
    for (const shift of shifts) {
        if (shift.counted === null || shift.expected === null) continue;
        const row = of(shift.closedBy);
        row.variance = (row.variance ?? 0) + (shift.counted - shift.expected);
    }
    return people;
}

/** The venue's totals over a period, the baseline a person's rate is measured against. */
export function baselineOf(events: readonly ExceptionEvent[], checks: readonly CheckFact[]): Baseline {
    const counts = zero();
    for (const event of events) {
        const found = classify(event);
        if (found) counts[found.kind] += 1;
    }
    const served = checks.reduce((s, c) => s + c.served, 0);
    const charged = checks.reduce((s, c) => s + c.charged, 0);
    return { checks: checks.length, served, gap: Math.max(0, served - charged), counts };
}

/**
 * The report for a period. `baseline` is the venue over a longer window
 * (the last 28 days); without one, the period itself.
 */
export function exceptionsReport(input: {
    readonly events: readonly ExceptionEvent[];
    readonly checks: readonly CheckFact[];
    readonly shifts: readonly ShiftFact[];
    readonly settings: Pick<LossPrevention, "outlierFactor" | "outlierMinimum" | "varianceTolerance">;
    readonly baseline?: Baseline;
}): ExceptionsReport {
    const { settings } = input;
    const base = input.baseline ?? baselineOf(input.events, input.checks);
    const people: PersonRow[] = [];
    for (const [name, row] of tally(input.events, input.checks, input.shifts)) {
        const flags: ExceptionFlag[] = [];
        for (const kind of EXCEPTION_KINDS) {
            const count = row.counts[kind];
            if (count < settings.outlierMinimum) continue;
            const venueRate = base.counts[kind] / Math.max(base.checks, 1);
            const ownRate = count / Math.max(row.checks, 1);
            if (ownRate > settings.outlierFactor * venueRate) flags.push(kind);
        }
        const gap = Math.max(0, row.served - row.charged);
        const venueShare = base.served > 0 ? base.gap / base.served : 0;
        if (gap > 0 && row.served > 0 && row.checks >= settings.outlierMinimum && gap / row.served > settings.outlierFactor * venueShare) flags.push("gap");
        if (row.variance !== null && Math.abs(row.variance) > settings.varianceTolerance) flags.push("variance");
        people.push({ name, checks: row.checks, served: row.served, charged: row.charged, gap, counts: row.counts, amounts: row.amounts, variance: row.variance, flags });
    }
    people.sort((a, b) => b.flags.length - a.flags.length || b.gap - a.gap || a.name.localeCompare(b.name));
    return { people, flagged: people.filter((p) => p.flags.length > 0).length };
}
