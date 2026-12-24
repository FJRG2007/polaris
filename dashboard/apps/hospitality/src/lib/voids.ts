/**
 * The voids and adjustments log, read from the audit trail (model/void-log):
 * a page of rows for a venue and a range of days, optionally one person's,
 * newest first; the people who appear in the range, for the filter; and the
 * summary a shift's Z prints.
 *
 * Bounded reads on the (venueId, at) index: a page is at most PAGE rows plus
 * the ones a filter drops, never the whole history.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { VOID_AUDIT_KINDS, voidEntry, voidTotals, type VoidEntry, type VoidTotal } from "../model/void-log";

export const VOID_PAGE = 100;
/** The kinds recorded with the shift that took them. */
const SHIFT_KINDS = new Set(["order.refund", "order.reopen", "order.walkout"]);
/** How many audit rows one page may read to fill itself: unsent removals and taken-off discounts are skipped. */
const SCAN = VOID_PAGE * 4;

export interface VoidLogInput {
    readonly venueId: string;
    readonly from: Date;
    readonly to: Date;
    /** Only this person's (the name the audit recorded). */
    readonly by?: string;
    /** The `at` of the last row already shown: the page continues before it. */
    readonly before?: Date;
}

export interface VoidLogPage {
    readonly entries: VoidEntry[];
    /** Where the next page starts, null at the end of the range. */
    readonly next: string | null;
    /** Ticket and table of the checks on this page, by order id. */
    readonly orders: Record<string, { ticketNo: string | null; place: string }>;
}

export async function readVoidLog(input: VoidLogInput): Promise<VoidLogPage> {
    const upper = input.before && input.before < input.to ? input.before : input.to;
    const rows = await prisma.hospitalityAuditEvent.findMany({
        where: {
            venueId: input.venueId,
            kind: { in: [...VOID_AUDIT_KINDS] },
            at: { gte: input.from, lt: upper },
            ...(input.by !== undefined ? { actorName: input.by } : {})
        },
        orderBy: { at: "desc" },
        take: SCAN,
        select: { id: true, kind: true, orderId: true, actorName: true, at: true, payload: true }
    });
    const entries = rows.flatMap((row) => {
        const entry = voidEntry(row);
        return entry ? [entry] : [];
    });
    const page = entries.slice(0, VOID_PAGE);
    const last = page.length === VOID_PAGE ? page[page.length - 1]! : rows.length === SCAN ? { at: rows[rows.length - 1]!.at.toISOString() } : null;
    const orderIds = [...new Set(page.flatMap((e) => (e.orderId ? [e.orderId] : [])))];
    const orders = orderIds.length
        ? await prisma.hospitalityOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, ticketNo: true, label: true, tableId: true } })
        : [];
    const tableIds = [...new Set(orders.flatMap((o) => (o.tableId ? [o.tableId] : [])))];
    const tables = tableIds.length ? await prisma.hospitalityTable.findMany({ where: { id: { in: tableIds } }, select: { id: true, name: true } }) : [];
    const tableName = new Map(tables.map((t) => [t.id, t.name]));
    return {
        entries: page,
        next: last ? last.at : null,
        orders: Object.fromEntries(orders.map((o) => [o.id, { ticketNo: o.ticketNo, place: (o.tableId ? tableName.get(o.tableId) : undefined) ?? o.label }]))
    };
}

/** The people with a row in the range, for the filter: at most 200, by name. */
export async function voidPeople(venueId: string, from: Date, to: Date): Promise<string[]> {
    const rows = await prisma.hospitalityAuditEvent.groupBy({
        by: ["actorName"],
        where: { venueId, kind: { in: [...VOID_AUDIT_KINDS] }, at: { gte: from, lt: to } },
        orderBy: { actorName: "asc" },
        take: 200
    });
    return rows.map((r) => r.actorName).filter(Boolean);
}

/**
 * A shift's voids per kind, for its X and Z: what happened on the checks the
 * shift closed (an item taken off a check that is still open counts in the
 * shift that closes it), and the refunds the shift gave.
 */
export async function shiftVoids(shiftId: string, orderIds: readonly string[]): Promise<VoidTotal[]> {
    const rows = await prisma.hospitalityAuditEvent.findMany({
        where: {
            kind: { in: [...VOID_AUDIT_KINDS] },
            OR: [{ shiftId }, ...(orderIds.length ? [{ orderId: { in: [...orderIds] } }] : [])]
        },
        select: { id: true, kind: true, orderId: true, shiftId: true, actorName: true, at: true, payload: true },
        take: 5000
    });
    const entries = rows.flatMap((row) => {
        // Money given back belongs to the shift that gave it, even on a check an earlier shift closed.
        if (SHIFT_KINDS.has(row.kind) && row.shiftId !== shiftId) return [];
        const entry = voidEntry(row);
        return entry ? [entry] : [];
    });
    return voidTotals(entries);
}
