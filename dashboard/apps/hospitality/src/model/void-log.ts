/**
 * The voids and adjustments log: every item taken off after the kitchen had
 * it, every check closed with sent items on it, every paid ticket reopened or
 * refunded, every comp and discount, every walk-out - who, when, what, how
 * much and why, read from the audit trail that is written in the same
 * transaction as the change and never updated or deleted.
 *
 * The shape follows what the established POS reports carry (Square's "Comps &
 * voids", Toast's void report, Loyverse's receipts with refunds): one row per
 * event with the employee, the reason and the amount, filterable by employee
 * and day, and a summary per kind in the Z.
 *
 * Read total: an event written before a field existed still shows, with what
 * it has; an amount that was never recorded is null ("not known"), never 0.
 *
 * Pure, in cents.
 */

import { z } from "zod";
import { lineTotal, type PricedLine } from "./pricing";

export const VOID_KINDS = [
    "lineVoid",
    "checkVoid",
    "reopen",
    "refund",
    "paymentVoid",
    "billReopen",
    "comp",
    "discount",
    "walkout"
] as const;
export type VoidKind = (typeof VOID_KINDS)[number];

/** The audit kinds the log is read from. */
export const VOID_AUDIT_KINDS = [
    "line.remove",
    "order.void",
    "order.reopen",
    "order.refund",
    "payment.void",
    "order.unbilled",
    "order.discount",
    "order.walkout"
] as const;

/** A discount of the whole line or check: a comp is one that takes all of it. */
export const COMP_BP = 10_000;

export interface AuditRow {
    readonly id: string;
    readonly kind: string;
    readonly orderId: string | null;
    readonly actorName: string;
    readonly at: Date;
    readonly payload: unknown;
}

export interface VoidEntry {
    readonly id: string;
    readonly kind: VoidKind;
    readonly at: string;
    readonly orderId: string | null;
    readonly by: string;
    /** The manager who signed it, when one did. */
    readonly approvedBy: string | null;
    /** The item ("2 x Beer") or nothing for a whole check. */
    readonly what: string;
    readonly reason: string;
    /** Cents taken off, given back or lost; null when the event did not record it. */
    readonly amount: number | null;
    /** The ticket number of a paid check, when the event carries it. */
    readonly ticketNo: string | null;
}

const int = z.number().int();
const approved = z.object({ name: z.string() }).nullish();
const modifiers = z
    .array(
        z
            .object({
                name: z.string().default(""),
                price: int,
                count: int.optional(),
                paid: int.optional(),
                remove: z.boolean().optional()
            })
            .passthrough()
    )
    .catch([]);
const discount = z
    .object({
        kind: z.enum(["percent", "amount"]),
        value: z.number(),
        reason: z.string().default("")
    })
    .nullish()
    .catch(null);

const removed = z
    .object({
        reason: z.string().default(""),
        approvedBy: approved,
        line: z
            .object({
                name: z.string(),
                quantity: int,
                unitPrice: int,
                taxRateBp: int.default(0),
                status: z.string().default("sent"),
                modifiers: modifiers.default([]),
                discount,
                promoOff: int.nullish(),
                surcharge: int.nullish()
            })
            .passthrough()
    })
    .passthrough();

const voided = z
    .object({
        reason: z.string().default(""),
        fired: int.default(0),
        approvedBy: approved,
        total: int.optional()
    })
    .passthrough();
const reopened = z
    .object({
        reason: z.string().default(""),
        ticketNo: z.string().nullish(),
        approvedBy: approved,
        refunded: z.array(z.object({ amount: int, tip: int.default(0) }).passthrough()).optional()
    })
    .passthrough();
const refunded = z
    .object({
        reason: z.string().default(""),
        amount: int,
        ticketNo: z.string().nullish(),
        approvedBy: approved
    })
    .passthrough();
const discounted = z
    .object({
        discount,
        approvedBy: approved,
        off: int.optional(),
        gross: int.optional(),
        what: z.string().optional()
    })
    .passthrough();
const paymentVoided = z
    .object({
        reason: z.string().default(""),
        amount: int,
        tip: int.default(0),
        approvedBy: approved
    })
    .passthrough();
const unbilled = z.object({ reason: z.string().default(""), approvedBy: approved }).passthrough();
const walked = z
    .object({ reason: z.string().default(""), lost: int, approvedBy: approved })
    .passthrough();

/** What a removed line was worth: the one pricing function, on the line as it was stored. */
export function removedLineAmount(line: z.infer<typeof removed>["line"]): number {
    const priced: PricedLine = {
        unitPrice: line.unitPrice,
        quantity: line.quantity,
        taxRateBp: line.taxRateBp,
        modifiers: line.modifiers.map((m) => ({
            name: m.name,
            price: m.price,
            count: m.count,
            paid: m.paid,
            remove: m.remove
        })),
        discount: line.discount
            ? { kind: line.discount.kind, value: line.discount.value, reason: line.discount.reason }
            : null,
        promoOff: line.promoOff ?? null,
        surcharge: line.surcharge ?? null
    };
    return lineTotal(priced);
}

/** Whether a discount gives the whole thing away. */
export function isComp(value: { kind: string; value: number } | null | undefined): boolean {
    return value?.kind === "percent" && value.value >= COMP_BP;
}

/** "2 x Beer"; one unit is just its name. */
export function itemText(name: string, quantity: number): string {
    return quantity === 1 ? name : `${quantity} x ${name}`;
}

/**
 * One audit event as a log row, or null when it is not one: an unsent item
 * taken off (nothing was made), a check closed with nothing sent, a discount
 * taken off again, or an event too damaged to read.
 */
export function voidEntry(row: AuditRow): VoidEntry | null {
    const base = { id: row.id, at: row.at.toISOString(), orderId: row.orderId, by: row.actorName };
    switch (row.kind) {
        case "line.remove": {
            const p = removed.safeParse(row.payload);
            if (!p.success || p.data.line.status === "pending") return null;
            return {
                ...base,
                kind: "lineVoid",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: itemText(p.data.line.name, p.data.line.quantity),
                reason: p.data.reason,
                amount: removedLineAmount(p.data.line),
                ticketNo: null
            };
        }
        case "order.void": {
            const p = voided.safeParse(row.payload);
            if (!p.success || p.data.fired === 0) return null;
            return {
                ...base,
                kind: "checkVoid",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: "",
                reason: p.data.reason,
                amount: p.data.total ?? null,
                ticketNo: null
            };
        }
        case "order.reopen": {
            const p = reopened.safeParse(row.payload);
            if (!p.success) return null;
            const amount = p.data.refunded
                ? p.data.refunded.reduce((sum, r) => sum + r.amount, 0)
                : null;
            return {
                ...base,
                kind: "reopen",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: "",
                reason: p.data.reason,
                amount,
                ticketNo: p.data.ticketNo ?? null
            };
        }
        case "order.refund": {
            const p = refunded.safeParse(row.payload);
            if (!p.success) return null;
            return {
                ...base,
                kind: "refund",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: "",
                reason: p.data.reason,
                amount: p.data.amount,
                ticketNo: p.data.ticketNo ?? null
            };
        }
        case "payment.void": {
            const p = paymentVoided.safeParse(row.payload);
            if (!p.success) return null;
            return {
                ...base,
                kind: "paymentVoid",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: "",
                reason: p.data.reason,
                amount: p.data.amount + p.data.tip,
                ticketNo: null
            };
        }
        case "order.unbilled": {
            const p = unbilled.safeParse(row.payload);
            if (!p.success) return null;
            return {
                ...base,
                kind: "billReopen",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: "",
                reason: p.data.reason,
                amount: 0,
                ticketNo: null
            };
        }
        case "order.discount": {
            const p = discounted.safeParse(row.payload);
            if (!p.success || !p.data.discount) return null;
            return {
                ...base,
                // As the sales report counts it: a comp takes all of what it applies to.
                kind: (
                    p.data.off !== undefined && p.data.gross !== undefined
                        ? p.data.gross > 0 && p.data.off === p.data.gross
                        : isComp(p.data.discount)
                )
                    ? "comp"
                    : "discount",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: p.data.what ?? "",
                reason: p.data.discount.reason,
                amount: p.data.off ?? null,
                ticketNo: null
            };
        }
        case "order.walkout": {
            const p = walked.safeParse(row.payload);
            if (!p.success) return null;
            return {
                ...base,
                kind: "walkout",
                approvedBy: p.data.approvedBy?.name ?? null,
                what: "",
                reason: p.data.reason,
                amount: p.data.lost,
                ticketNo: null
            };
        }
        default:
            return null;
    }
}

export interface VoidTotal {
    readonly kind: VoidKind;
    readonly count: number;
    /** What the rows with an amount add up to. */
    readonly amount: number;
    /** Rows whose amount was never recorded (older events): counted, not summed. */
    readonly unknown: number;
}

/** Per kind, in the log's order, only the kinds that happened. */
export function voidTotals(entries: readonly VoidEntry[]): VoidTotal[] {
    return VOID_KINDS.flatMap((kind) => {
        const of = entries.filter((e) => e.kind === kind);
        if (of.length === 0) return [];
        return [
            {
                kind,
                count: of.length,
                amount: of.reduce((sum, e) => sum + (e.amount ?? 0), 0),
                unknown: of.filter((e) => e.amount === null).length
            }
        ];
    });
}

/** Per person who did them, most money first. */
export function voidsByPerson(
    entries: readonly VoidEntry[]
): { by: string; count: number; amount: number }[] {
    const byName = new Map<string, { by: string; count: number; amount: number }>();
    for (const e of entries) {
        const row = byName.get(e.by) ?? { by: e.by, count: 0, amount: 0 };
        byName.set(e.by, { by: e.by, count: row.count + 1, amount: row.amount + (e.amount ?? 0) });
    }
    return [...byName.values()].sort((a, b) => b.amount - a.amount || a.by.localeCompare(b.by));
}
