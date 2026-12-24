/**
 * The REST API's reads that no screen makes in this shape: the venues one
 * page at a time, and the orders of any day for another system to sync
 * (the floor only reads the checks still open; the till only the shift's).
 * Each is a page bounded by its `take`, read with `take + 1` to know
 * whether there is another, and the money in it is what the screens show:
 * the line totals and the check's totals come from model/pricing, the
 * stored total of a closed check is the one its ticket printed.
 *
 * Called by routes that already checked the key's scope. Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { LIVE, STANDING } from "./audit";
import { lineView, readDiscount } from "./orders";
import { channelOf } from "../model/availability";
import { lineTotal, orderTotals } from "../model/pricing";
import { pageOf, type Page, type TimeCursor } from "../model/api";
import { shelfForUser, venueFilter, venueShelfWhere } from "./shelf";

// ---------------------------------------------------------------- venues

export interface ApiVenue {
    readonly id: string;
    readonly name: string;
    readonly businessName: string;
    readonly taxId: string;
    readonly address: string;
    readonly currency: string;
    readonly country: string;
    readonly timeZone: string;
    readonly pricesIncludeTax: boolean;
}

const VENUE_FIELDS = {
    id: true,
    name: true,
    businessName: true,
    taxId: true,
    address: true,
    currency: true,
    country: true,
    timeZone: true,
    pricesIncludeTax: true
} as const;

/**
 * The venues in the menu's order, a page at a time: those on the key owner's
 * personal shelf - every venue with no organization. Another organization's
 * venue is not listed.
 */
export async function readVenuePage(input: {
    take: number;
    after: string | null;
    userId: string;
}): Promise<Page<ApiVenue>> {
    const rows = await prisma.hospitalityVenue.findMany({
        where: venueShelfWhere(await shelfForUser(input.userId)),
        select: VENUE_FIELDS,
        orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        ...(input.after ? { cursor: { id: input.after }, skip: 1 } : {}),
        take: input.take + 1
    });
    return pageOf(
        rows,
        input.take,
        (v) => v,
        (v) => v.id
    );
}

/**
 * Whether a venue exists on the caller's shelf; a route asked about another
 * id - or another organization's venue - answers 404.
 */
export async function venueExists(venueId: string, userId: string): Promise<boolean> {
    return (
        (await prisma.hospitalityVenue.count({
            where: { id: venueId, ...venueShelfWhere(await shelfForUser(userId)) }
        })) > 0
    );
}

// ---------------------------------------------------------------- orders

export interface OrderQuery {
    readonly venueId: string | null;
    readonly status: string | null;
    /** Opened at or after / before. */
    readonly from: string | null;
    readonly to: string | null;
    readonly updatedSince: string | null;
    readonly take: number;
    readonly after: TimeCursor | null;
    /** The key's owner; only the venues on their shelf are read. */
    readonly userId: string;
}

export interface ApiOrderSummary {
    readonly id: string;
    readonly venueId: string;
    readonly status: string;
    readonly channel: string;
    readonly tableId: string | null;
    readonly label: string;
    readonly covers: number;
    readonly waiterName: string;
    readonly ticketNo: string | null;
    /** The check's total once it is closed (what its ticket printed); null while it is open. */
    readonly total: number | null;
    readonly customerId: string | null;
    readonly openedAt: string;
    readonly closedAt: string | null;
    readonly updatedAt: string;
}

type OrderRow = Prisma.HospitalityOrderGetPayload<object>;

function summaryOf(o: OrderRow): ApiOrderSummary {
    return {
        id: o.id,
        venueId: o.venueId,
        status: o.status,
        channel: channelOf(o),
        tableId: o.tableId,
        label: o.label,
        covers: o.covers,
        waiterName: o.waiterName,
        ticketNo: o.ticketNo,
        total: LIVE.includes(o.status) ? null : o.total,
        customerId: o.customerId,
        openedAt: o.openedAt.toISOString(),
        closedAt: o.closedAt?.toISOString() ?? null,
        updatedAt: o.updatedAt.toISOString()
    };
}

/** Orders after a cursor: changed later, or at the same instant with a later id. */
function changedAfter(cursor: TimeCursor | null): Prisma.HospitalityOrderWhereInput {
    if (!cursor) return {};
    const at = new Date(cursor.t);
    return { OR: [{ updatedAt: { gt: at } }, { updatedAt: at, id: { gt: cursor.i } }] };
}

/**
 * Orders, oldest change first, so a sync resumes where it stopped: a check
 * changed after it was read (paid, a line added) comes round again at the
 * end, never skipped.
 */
export async function readOrderPage(query: OrderQuery): Promise<Page<ApiOrderSummary>> {
    const opened =
        query.from || query.to
            ? {
                  openedAt: {
                      ...(query.from ? { gte: new Date(query.from) } : {}),
                      ...(query.to ? { lt: new Date(query.to) } : {})
                  }
              }
            : {};
    const venue = await venueFilter(query.venueId, query.userId);
    const rows = await prisma.hospitalityOrder.findMany({
        where: {
            AND: [
                {
                    ...venue,
                    ...(query.status ? { status: query.status } : {}),
                    ...(query.updatedSince
                        ? { updatedAt: { gte: new Date(query.updatedSince) } }
                        : {}),
                    ...opened
                },
                changedAfter(query.after)
            ]
        },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: query.take + 1
    });
    return pageOf(rows, query.take, summaryOf, (o) => ({ t: o.updatedAt.toISOString(), i: o.id }));
}

export interface ApiOrder extends ApiOrderSummary {
    readonly note: string;
    readonly pickupNo: number | null;
    readonly allergies: readonly string[];
    readonly discount: ReturnType<typeof readDiscount>;
    readonly lines: ReadonlyArray<ReturnType<typeof lineView> & { readonly total: number }>;
    /** Worked out as the till does: per line, discounts, service, taxes per rate. */
    readonly totals: ReturnType<typeof orderTotals>;
    readonly payments: ReadonlyArray<{
        id: string;
        method: string;
        amount: number;
        tip: number;
        rounding: number;
        accountId: string | null;
        byName: string;
        createdAt: string;
    }>;
    readonly refunds: ReadonlyArray<{
        id: string;
        kind: string;
        method: string;
        amount: number;
        tip: number;
        reason: string;
        byName: string;
        createdAt: string;
    }>;
    /** Full and rectifying invoices of the check, by id and number. */
    readonly invoices: ReadonlyArray<{ id: string; kind: string; number: string }>;
}

/**
 * One order with its lines, payments, refunds and invoices; null for an id
 * that is no order, or one of a venue off the caller's shelf.
 */
export async function readApiOrder(orderId: string, userId: string): Promise<ApiOrder | null> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        include: {
            lines: { orderBy: { createdAt: "asc" }, take: 2000 },
            payments: { where: STANDING, orderBy: { createdAt: "asc" }, take: 500 },
            refunds: { where: { kind: { not: "void" } }, orderBy: { createdAt: "asc" }, take: 500 },
            invoices: {
                orderBy: { issuedAt: "asc" },
                select: { id: true, kind: true, number: true },
                take: 50
            }
        }
    });
    if (!order || !(await venueExists(order.venueId, userId))) return null;
    const lines = order.lines.map(lineView);
    const discount = readDiscount(order.discount);
    return {
        ...summaryOf(order),
        note: order.note,
        pickupNo: order.pickupNo,
        allergies: order.allergies,
        discount,
        lines: lines.map((l) => ({ ...l, total: l.status === "void" ? 0 : lineTotal(l) })),
        totals: orderTotals(lines, discount, order.taxIncluded, order.serviceBp),
        payments: order.payments.map((p) => ({
            id: p.id,
            method: p.method,
            amount: p.amount,
            tip: p.tip,
            rounding: p.rounding,
            accountId: p.accountId,
            byName: p.byName,
            createdAt: p.createdAt.toISOString()
        })),
        refunds: order.refunds.map((r) => ({
            id: r.id,
            kind: r.kind,
            method: r.method,
            amount: r.amount,
            tip: r.tip,
            reason: r.reason,
            byName: r.byName,
            createdAt: r.createdAt.toISOString()
        })),
        invoices: order.invoices
    };
}
