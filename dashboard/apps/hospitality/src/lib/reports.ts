/**
 * The owner's sales report: any range of days at one venue, grouped by hour,
 * day, product, category, waiter, table, area and payment method, with comps,
 * discounts, voids, refunds, covers and the period before to compare with.
 *
 * Every figure is summed by the database over the checks closed in the range
 * (the `venueId, status, closedAt` index), never by reading the checks here:
 * a year of a busy bar is a handful of grouped rows on the wire. Each list is
 * capped, and each total is taken before the cap, so a long tail of reasons
 * or products never changes a total. The queries run in one repeatable-read
 * transaction, so a payment landing halfway through cannot make the parts
 * disagree with the whole.
 *
 * A line's money is worked out the way model/pricing.ts does it - unit price
 * plus modifiers, times quantity; a percent discount rounded half away from
 * zero and never more than the line, then the offer, never more than what is
 * left, then the area surcharge; the check's discount, then its service
 * charge - so the report and the tickets agree to the cent. Sales are the totals stored on the checks when they were paid.
 *
 * Across venues, each venue's report is read on its own (its own zone, its own
 * business day) and model/report-venues.ts adds them up per currency.
 *
 * Called by actions that already checked `hospitality.manage`. Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { venueZone } from "../model/availability";
import { resolveRange, type ReportInput, type ReportRange } from "../model/report-ranges";
import {
    ADJUSTMENT_KINDS,
    foldReport,
    type AdjustmentRow,
    type MethodRow,
    type OrderGroupRow,
    type ProductRow,
    type RefundRow,
    type ReportRows,
    type SalesReport,
    type TipShareRow,
    type VoidRow
} from "../model/report-shape";
import { ALL_VENUES_CAP, allVenues, type AllVenuesReport } from "../model/report-venues";

/** The longest lists one report returns; their totals are counted before the cut. */
export const LIST_CAP = { products: 500, groups: 200 } as const;

/** Postgres answers sums as bigint; every amount here is cents, far inside 2^53. */
function num(value: unknown): number {
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "number") return value;
    if (typeof value === "string" && value.trim() !== "") return Number(value);
    return 0;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** What a stored discount takes off `gross`, in SQL, as model/pricing.ts `discountOf` does. */
export function discountSql(gross: Prisma.Sql, discount: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`(CASE
        WHEN ${gross} <= 0 OR jsonb_typeof(${discount}) IS DISTINCT FROM 'object' OR jsonb_typeof(${discount}->'value') IS DISTINCT FROM 'number' THEN 0
        WHEN ${discount}->>'kind' = 'percent' THEN LEAST(${gross}, round(${gross} * LEAST(GREATEST((${discount}->>'value')::numeric, 0), 10000) / 10000))
        ELSE LEAST(${gross}, GREATEST(0, round((${discount}->>'value')::numeric)))
    END)`;
}

/** The checks of the venue closed in `[start, end)` with one of `statuses`. */
function closed(venueId: string, statuses: readonly string[], start: Date, end: Date): Prisma.Sql {
    return Prisma.sql`o."venueId" = ${venueId}::uuid AND o.status IN (${Prisma.join([...statuses])}) AND o."closedAt" >= ${start} AND o."closedAt" < ${end}`;
}

/** Paid checks grouped every way at once: one pass over the index. */
function orderGroups(venueId: string, range: ReportRange): Prisma.Sql {
    const local = Prisma.sql`(o."closedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${range.zone}`;
    return Prisma.sql`
        SELECT CASE
                   WHEN GROUPING(s.hour) = 0 THEN 'hour'
                   WHEN GROUPING(s.day) = 0 THEN 'day'
                   WHEN GROUPING(s.waiter) = 0 THEN 'waiter'
                   WHEN GROUPING(s."tableId", s."tableName") = 0 THEN 'table'
                   WHEN GROUPING(s."areaId", s."areaName") = 0 THEN 'area'
                   WHEN GROUPING(s.channel) = 0 THEN 'channel'
                   ELSE 'total'
               END AS dim,
               s.hour, s.day, s.waiter, s."tableId", s."tableName", s."areaId", s."areaName", s.channel,
               COUNT(*)::int AS orders, COALESCE(SUM(s.total), 0)::bigint AS sales, COALESCE(SUM(s.covers), 0)::bigint AS covers
        FROM (
            SELECT o.total, o.covers, o."waiterName" AS waiter, o."tableId", t.name AS "tableName", o."areaId", a.name AS "areaName",
                   -- As model/availability channelOf: a delivery says so, a table's check is dine-in, any other takeaway.
                   CASE WHEN o.channel = 'delivery' THEN 'delivery' WHEN o."tableId" IS NULL THEN 'takeaway' ELSE 'dineIn' END AS channel,
                   EXTRACT(HOUR FROM ${local})::int AS hour,
                   -- The business day: until the venue's day ends, a sale is the night before's.
                   to_char(${local} - make_interval(mins => ${range.dayEndsAt}::int), 'YYYY-MM-DD') AS day
            FROM "HospitalityOrder" o
            LEFT JOIN "HospitalityTable" t ON t.id = o."tableId"
            LEFT JOIN "HospitalityArea" a ON a.id = o."areaId"
            WHERE ${closed(venueId, ["paid"], range.start, range.end)}
        ) s
        GROUP BY GROUPING SETS ((), (s.hour), (s.day), (s.waiter), (s."tableId", s."tableName"), (s."areaId", s."areaName"), (s.channel))`;
}

/** The lines of the checks closed in the range, each with its gross (unit plus modifiers, times quantity). */
function lines(venueId: string, range: ReportRange): Prisma.Sql {
    return Prisma.sql`
        o AS (
            SELECT o.id, o.status, o."waiterName", o.discount, o."serviceBp" FROM "HospitalityOrder" o
            WHERE ${closed(venueId, ["paid", "walkout", "void"], range.start, range.end)}
        ),
        l AS (
            SELECT l.id, l."orderId", l."productId", l.name, l.quantity, l.status, l."remakeOf", l."sentAt", l.discount,
                   l."promoOff", l."promoName", l.surcharge,
                   o.status AS "orderStatus", o."waiterName" AS waiter, o.discount AS "orderDiscount", o."serviceBp",
                   ((l."unitPrice" + COALESCE((
                       SELECT SUM(CASE WHEN jsonb_typeof(m->'price') = 'number' THEN (m->>'price')::numeric ELSE 0 END)
                       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.modifiers) = 'array' THEN l.modifiers ELSE '[]'::jsonb END) m
                   ), 0)) * l.quantity) AS gross
            FROM "HospitalityOrderLine" l JOIN o ON o.id = l."orderId"
        )`;
}

function products(venueId: string, range: ReportRange): Prisma.Sql {
    return Prisma.sql`
        WITH ${lines(venueId, range)}
        SELECT l."productId", l.name, p."categoryId", c.name AS category,
               SUM(l.quantity)::bigint AS quantity, SUM(l.gross)::bigint AS gross,
               SUM(SUM(l.gross)) OVER ()::bigint AS "allGross"
        FROM l
        LEFT JOIN "HospitalityProduct" p ON p.id = l."productId"
        LEFT JOIN "HospitalityCategory" c ON c.id = p."categoryId"
        WHERE l."orderStatus" = 'paid' AND l.status <> 'void' AND l."remakeOf" IS NULL
        GROUP BY l."productId", l.name, p."categoryId", c.name
        ORDER BY gross DESC, quantity DESC
        LIMIT ${LIST_CAP.products}`;
}

/**
 * What changed a check from its lines' gross: discounts and comps (a discount
 * that took the whole line or the whole check) by reason and waiter, offers by
 * name, and what was added on top - area surcharges and the service charge.
 */
function adjustments(venueId: string, range: ReportRange): Prisma.Sql {
    return Prisma.sql`
        WITH ${lines(venueId, range)},
        lo AS (
            SELECT l.*, CASE WHEN l.status = 'void' THEN 0 ELSE ${discountSql(Prisma.raw("l.gross"), Prisma.raw("l.discount"))} END AS off
            FROM l WHERE l."orderStatus" = 'paid'
        ),
        lt AS (
            SELECT lo.*,
                   CASE WHEN lo.status = 'void' OR lo.gross <= 0 THEN 0 ELSE LEAST(GREATEST(lo."promoOff", 0), lo.gross - lo.off) END AS promo,
                   CASE WHEN lo.status = 'void' THEN 0 ELSE GREATEST(lo.surcharge, 0) END AS added
            FROM lo
        ),
        ot AS (
            SELECT lt."orderId", lt.waiter, lt."orderDiscount" AS discount, lt."serviceBp",
                   COALESCE(SUM(lt.gross - lt.off - lt.promo + lt.added) FILTER (WHERE lt.status <> 'void'), 0) AS subtotal
            FROM lt GROUP BY lt."orderId", lt.waiter, lt."orderDiscount", lt."serviceBp"
        ),
        oo AS (SELECT ot.*, ${discountSql(Prisma.raw("ot.subtotal"), Prisma.raw("ot.discount"))} AS off FROM ot),
        os AS (SELECT oo.*, GREATEST(0, round((oo.subtotal - oo.off) * LEAST(GREATEST(oo."serviceBp", 0), 10000) / 10000.0)) AS service FROM oo),
        a AS (
            SELECT CASE WHEN lt.off = lt.gross THEN 'comp' ELSE 'discount' END AS kind, COALESCE(lt.discount->>'reason', '') AS reason, lt.waiter AS staff, lt.off AS amount
            FROM lt WHERE lt.off > 0
            UNION ALL
            SELECT 'promotion', lt."promoName", lt.waiter, lt.promo FROM lt WHERE lt.promo > 0
            UNION ALL
            SELECT 'surcharge', '', lt.waiter, lt.added FROM lt WHERE lt.added > 0
            UNION ALL
            SELECT CASE WHEN os.off = os.subtotal THEN 'comp' ELSE 'discount' END, COALESCE(os.discount->>'reason', ''), os.waiter, os.off
            FROM os WHERE os.off > 0
            UNION ALL
            SELECT 'service', '', os.waiter, os.service FROM os WHERE os.service > 0
        )
        SELECT a.kind, a.reason, a.staff, COUNT(*)::int AS count, SUM(a.amount)::bigint AS amount,
               SUM(CASE WHEN a.kind = 'comp' THEN SUM(a.amount) ELSE 0 END) OVER ()::bigint AS "allComps",
               SUM(CASE WHEN a.kind = 'discount' THEN SUM(a.amount) ELSE 0 END) OVER ()::bigint AS "allDiscounts",
               SUM(CASE WHEN a.kind = 'promotion' THEN SUM(a.amount) ELSE 0 END) OVER ()::bigint AS "allPromotions",
               SUM(CASE WHEN a.kind = 'surcharge' THEN SUM(a.amount) ELSE 0 END) OVER ()::bigint AS "allSurcharges",
               SUM(CASE WHEN a.kind = 'service' THEN SUM(a.amount) ELSE 0 END) OVER ()::bigint AS "allService"
        FROM a GROUP BY a.kind, a.reason, a.staff
        ORDER BY amount DESC
        LIMIT ${LIST_CAP.groups}`;
}

/**
 * Lines taken off after they reached the kitchen (a line never sent is deleted,
 * not voided), with the reason and who said so from the audit trail, and the
 * remakes made at no charge.
 */
function voids(venueId: string, range: ReportRange): Prisma.Sql {
    return Prisma.sql`
        WITH ${lines(venueId, range)},
        v AS (
            SELECT 'void' AS dim, COALESCE(NULLIF(r.reason, ''), NULLIF(w.reason, ''), '') AS reason,
                   COALESCE(NULLIF(r.actor, ''), NULLIF(w.actor, ''), l.waiter) AS staff,
                   COUNT(*)::int AS count, SUM(l.quantity)::bigint AS quantity, SUM(l.gross)::bigint AS amount
            FROM l
            LEFT JOIN LATERAL (
                SELECT e.payload->>'reason' AS reason, e."actorName" AS actor FROM "HospitalityAuditEvent" e
                WHERE e."subjectId" = l.id AND e.kind = 'line.remove' ORDER BY e.at DESC LIMIT 1
            ) r ON true
            LEFT JOIN LATERAL (
                SELECT e.payload->>'reason' AS reason, e."actorName" AS actor FROM "HospitalityAuditEvent" e
                WHERE e."orderId" = l."orderId" AND e.kind = 'order.void' ORDER BY e.at DESC LIMIT 1
            ) w ON l."orderStatus" = 'void'
            WHERE l.status = 'void' AND l."sentAt" IS NOT NULL
            GROUP BY 2, 3
        )
        SELECT u.* FROM (
            SELECT v.*, SUM(v.count) OVER ()::bigint AS "allCount", SUM(v.amount) OVER ()::bigint AS "allAmount"
            FROM v
            UNION ALL
            SELECT 'remake', '', '', COUNT(*)::int, COALESCE(SUM(l.quantity), 0)::bigint, 0::bigint, 0::bigint, 0::bigint
            FROM l WHERE l."remakeOf" IS NOT NULL AND l.status <> 'void' AND l."orderStatus" = 'paid'
        ) u
        -- The remakes' row first, so the cap never cuts it.
        ORDER BY (u.dim = 'remake') DESC, u.amount DESC
        LIMIT ${LIST_CAP.groups + 1}`;
}

function methods(venueId: string, range: ReportRange): Prisma.Sql {
    return Prisma.sql`
        SELECT p.method, COUNT(*)::int AS count, SUM(p.amount + p.rounding)::bigint AS amount, SUM(p.tip)::bigint AS tips
        FROM "HospitalityPayment" p JOIN "HospitalityOrder" o ON o.id = p."orderId"
        WHERE ${closed(venueId, ["paid"], range.start, range.end)}
          -- A payment voided before the check was paid never paid it (lib/corrections).
          AND NOT EXISTS (SELECT 1 FROM "HospitalityRefund" v WHERE v."paymentId" = p.id)
        GROUP BY p.method`;
}

function walkouts(venueId: string, range: ReportRange): Prisma.Sql {
    return Prisma.sql`
        SELECT COUNT(*)::int AS count,
               COALESCE(SUM(o.total - COALESCE((SELECT SUM(p.amount + p.rounding) FROM "HospitalityPayment" p WHERE p."orderId" = o.id
                   AND NOT EXISTS (SELECT 1 FROM "HospitalityRefund" v WHERE v."paymentId" = p.id)), 0)), 0)::bigint AS lost
        FROM "HospitalityOrder" o
        WHERE ${closed(venueId, ["walkout"], range.start, range.end)}`;
}

/**
 * Money given back in `[start, end)` at the venue, whenever its check was paid.
 * A payment voided on a check still open is left out: the check's sale counts once, when it was paid.
 */
function refunds(venueId: string, start: Date, end: Date, cap: number): Prisma.Sql {
    return Prisma.sql`
        SELECT r.kind, r.method, r.reason, COUNT(*)::int AS count, SUM(r.amount)::bigint AS amount,
               SUM(CASE WHEN r.kind = 'reopen' THEN 0 ELSE SUM(r.amount) END) OVER ()::bigint AS "allRefunds",
               SUM(CASE WHEN r.kind = 'reopen' THEN SUM(r.amount) ELSE 0 END) OVER ()::bigint AS "allReopened"
        FROM "HospitalityRefund" r JOIN "HospitalityOrder" o ON o.id = r."orderId"
        WHERE o."venueId" = ${venueId}::uuid AND r."createdAt" >= ${start} AND r."createdAt" < ${end} AND r.kind <> 'void'
        GROUP BY r.kind, r.method, r.reason
        ORDER BY amount DESC
        LIMIT ${cap}`;
}

/**
 * What each person took home from the venue's Z closed in `[start, end)`, as
 * each close stored its split (a Z closed before splits were stored has none).
 */
function tipShares(venueId: string, start: Date, end: Date): Prisma.Sql {
    return Prisma.sql`
        SELECT x->>'name' AS name, SUM((x->>'amount')::numeric)::bigint AS amount, COUNT(DISTINCT e."shiftId")::int AS shifts
        FROM "HospitalityAuditEvent" e
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.payload->'tipSplit'->'shares') = 'array' THEN e.payload->'tipSplit'->'shares' ELSE '[]'::jsonb END) x
        WHERE e."venueId" = ${venueId}::uuid AND e.kind = 'shift.close' AND e.at >= ${start} AND e.at < ${end}
          AND jsonb_typeof(x->'name') = 'string' AND jsonb_typeof(x->'amount') = 'number'
        GROUP BY 1
        ORDER BY amount DESC
        LIMIT ${LIST_CAP.groups}`;
}

function summary(venueId: string, start: Date, end: Date): Prisma.Sql {
    return Prisma.sql`
        SELECT COUNT(*)::int AS orders, COALESCE(SUM(o.total), 0)::bigint AS sales, COALESCE(SUM(o.covers), 0)::bigint AS covers,
               (SELECT COALESCE(SUM(r.amount), 0) FROM "HospitalityRefund" r JOIN "HospitalityOrder" x ON x.id = r."orderId"
                WHERE x."venueId" = ${venueId}::uuid AND r."createdAt" >= ${start} AND r."createdAt" < ${end} AND r.kind <> 'void')::bigint AS refunded
        FROM "HospitalityOrder" o
        WHERE ${closed(venueId, ["paid"], start, end)}`;
}

type Raw = Record<string, unknown>;

export interface ReportTotalsBeforeCap {
    readonly gross: number;
    readonly discounts: number;
    readonly comps: number;
    readonly promotions: number;
    readonly surcharges: number;
    readonly service: number;
    readonly voidCount: number;
    readonly voidAmount: number;
    readonly refunds: number;
    readonly reopened: number;
}

/** The raw answers, named and typed: the part of the report that is not SQL. */
export function readRows(raw: {
    orders: Raw[];
    products: Raw[];
    adjustments: Raw[];
    voids: Raw[];
    methods: Raw[];
    walkouts: Raw[];
    refunds: Raw[];
    previous: Raw[];
    tipShares?: Raw[];
}): { rows: ReportRows; sums: ReportTotalsBeforeCap } {
    const orders: OrderGroupRow[] = raw.orders.map((row) => {
        const dim = text(row.dim) as OrderGroupRow["dim"];
        const key =
            dim === "hour"
                ? String(num(row.hour))
                : dim === "day"
                  ? text(row.day)
                  : dim === "waiter"
                    ? text(row.waiter)
                    : dim === "table"
                      ? row.tableId
                          ? String(row.tableId)
                          : null
                      : dim === "area"
                        ? row.areaId
                            ? String(row.areaId)
                            : null
                        : dim === "channel"
                          ? text(row.channel) || null
                          : null;
        const name =
            dim === "waiter"
                ? text(row.waiter)
                : dim === "table"
                  ? text(row.tableName) || null
                  : dim === "area"
                    ? text(row.areaName) || null
                    : null;
        return {
            dim,
            key,
            name,
            orders: num(row.orders),
            sales: num(row.sales),
            covers: num(row.covers)
        };
    });
    const products: ProductRow[] = raw.products.map((row) => ({
        productId: row.productId ? String(row.productId) : null,
        name: text(row.name),
        categoryId: row.categoryId ? String(row.categoryId) : null,
        category: typeof row.category === "string" ? row.category : null,
        quantity: num(row.quantity),
        gross: num(row.gross)
    }));
    const adjustments: AdjustmentRow[] = raw.adjustments.map((row) => ({
        kind: ADJUSTMENT_KINDS.find((kind) => kind === row.kind) ?? "discount",
        reason: text(row.reason),
        by: text(row.staff),
        count: num(row.count),
        amount: num(row.amount)
    }));
    const voidRows = raw.voids.filter((row) => row.dim === "void");
    const remake = raw.voids.find((row) => row.dim === "remake");
    const voided: VoidRow[] = voidRows.map((row) => ({
        reason: text(row.reason),
        by: text(row.staff),
        count: num(row.count),
        quantity: num(row.quantity),
        amount: num(row.amount)
    }));
    const methodRows: MethodRow[] = raw.methods.map((row) => ({
        method: text(row.method),
        count: num(row.count),
        amount: num(row.amount),
        tips: num(row.tips)
    }));
    const refundRows: RefundRow[] = raw.refunds.map((row) => ({
        kind: text(row.kind),
        method: text(row.method),
        reason: text(row.reason),
        count: num(row.count),
        amount: num(row.amount)
    }));
    const shares: TipShareRow[] = (raw.tipShares ?? []).map((row) => ({
        name: text(row.name),
        amount: num(row.amount),
        shifts: num(row.shifts)
    }));
    const walk = raw.walkouts[0] ?? {};
    const before = raw.previous[0] ?? {};
    return {
        rows: {
            orders,
            products,
            adjustments,
            voids: voided,
            methods: methodRows,
            refunds: refundRows,
            walkouts: { count: num(walk.count), lost: num(walk.lost) },
            remakes: { count: num(remake?.count), quantity: num(remake?.quantity) },
            previous: {
                orders: num(before.orders),
                sales: num(before.sales),
                covers: num(before.covers),
                refunded: num(before.refunded)
            },
            tipShares: shares
        },
        sums: {
            gross: num(raw.products[0]?.allGross),
            discounts: num(raw.adjustments[0]?.allDiscounts),
            comps: num(raw.adjustments[0]?.allComps),
            promotions: num(raw.adjustments[0]?.allPromotions),
            surcharges: num(raw.adjustments[0]?.allSurcharges),
            service: num(raw.adjustments[0]?.allService),
            voidCount: num(voidRows[0]?.allCount),
            voidAmount: num(voidRows[0]?.allAmount),
            refunds: num(raw.refunds[0]?.allRefunds),
            reopened: num(raw.refunds[0]?.allReopened)
        }
    };
}

/** The report with its totals taken before any list was cut. */
export function withSums(report: SalesReport, sums: ReportTotalsBeforeCap): SalesReport {
    return {
        ...report,
        totals: {
            ...report.totals,
            gross: sums.gross,
            discounts: sums.discounts,
            comps: sums.comps,
            promotions: sums.promotions,
            surcharges: sums.surcharges,
            service: sums.service,
            refunds: sums.refunds,
            reopened: sums.reopened,
            refunded: sums.refunds + sums.reopened,
            net: report.totals.sales - sums.refunds - sums.reopened,
            voids: { count: sums.voidCount, amount: sums.voidAmount }
        }
    };
}

export interface ReportVenue {
    readonly id: string;
    readonly name: string;
    readonly currency: string;
    readonly zone: string;
    /** When its business day ends, in minutes after midnight. */
    readonly dayEndsAt: number;
}

const VENUE_FIELDS = {
    id: true,
    name: true,
    currency: true,
    country: true,
    timeZone: true,
    dayEndsAt: true
} as const;
const VENUE_ORDER = [{ position: "asc" as const }, { createdAt: "asc" as const }];

type VenueRow = {
    id: string;
    name: string;
    currency: string;
    country: string;
    timeZone: string;
    dayEndsAt: number;
};

function asReportVenue(venue: VenueRow, readerZone?: string | null): ReportVenue {
    return {
        id: venue.id,
        name: venue.name,
        currency: venue.currency,
        zone: venueZone(venue, readerZone),
        dayEndsAt: venue.dayEndsAt
    };
}

/** The venue asked for (or the first one) with the zone its days are counted in and when they end. */
export async function reportVenue(
    venueId: string | null,
    readerZone?: string | null,
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<ReportVenue | null> {
    const venue = await prisma.hospitalityVenue.findFirst({
        where: { ...(venueId ? { id: venueId } : {}), ...shelf },
        orderBy: VENUE_ORDER,
        select: VENUE_FIELDS
    });
    return venue ? asReportVenue(venue, readerZone) : null;
}

/** The venues a manager can pick from, in the menu's order (a picker searches them past 12). */
export interface VenueChoice {
    readonly id: string;
    readonly name: string;
    readonly currency: string;
}

/** How many venues the picker is sent. */
export const VENUE_CHOICES = 200;

/** `shelf` narrows the venues to the open workspace's (see `shelf.ts`); empty for an API key. */
export async function venueChoices(
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<VenueChoice[]> {
    return prisma.hospitalityVenue.findMany({
        where: shelf,
        orderBy: VENUE_ORDER,
        select: { id: true, name: true, currency: true },
        take: VENUE_CHOICES
    });
}

/** One venue's report for a range, as of `now`. */
export async function salesReport(
    venue: ReportVenue,
    input: Pick<ReportInput, "preset" | "from" | "to">,
    now: Date = new Date()
): Promise<SalesReport> {
    const range = resolveRange(input, venue.zone, now, venue.dayEndsAt);
    const run = (sql: Prisma.Sql) => prisma.$queryRaw<Raw[]>(sql);
    const [
        orders,
        productRows,
        adjustmentRows,
        voidRows,
        methodRows,
        walkoutRows,
        refundRows,
        previous,
        shareRows
    ] = await prisma.$transaction(
        [
            run(orderGroups(venue.id, range)),
            run(products(venue.id, range)),
            run(adjustments(venue.id, range)),
            run(voids(venue.id, range)),
            run(methods(venue.id, range)),
            run(walkouts(venue.id, range)),
            run(refunds(venue.id, range.start, range.end, LIST_CAP.groups)),
            run(summary(venue.id, range.previous.start, range.previous.end)),
            run(tipShares(venue.id, range.start, range.end))
        ],
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    const { rows, sums } = readRows({
        orders,
        products: productRows,
        adjustments: adjustmentRows,
        voids: voidRows,
        methods: methodRows,
        walkouts: walkoutRows,
        refunds: refundRows,
        previous,
        tipShares: shareRows
    });
    return withSums(
        foldReport(rows, range, { id: venue.id, name: venue.name, currency: venue.currency }),
        sums
    );
}

/** The report a manager asked for: their venue (or the first), refused when there is none to read. */
export async function readReport(
    input: ReportInput,
    now: Date = new Date(),
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<SalesReport | null> {
    const venue = await reportVenue(input.venueId, input.zone, shelf);
    if (!venue) {
        if (input.venueId) throw new HospitalityRefusal("orders.gone");
        return null;
    }
    return salesReport(venue, input, now);
}

/** How many venues' reports are read at once: each is one transaction, so the pool keeps room for the tills. */
const AT_ONCE = 4;

/**
 * Every venue's report for the same period, each on its own days, put
 * together per currency. Null with no venue at all.
 */
export async function readAllVenues(
    input: ReportInput,
    now: Date = new Date(),
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<AllVenuesReport | null> {
    const [rows, count] = await Promise.all([
        prisma.hospitalityVenue.findMany({
            where: shelf,
            orderBy: VENUE_ORDER,
            select: VENUE_FIELDS,
            take: ALL_VENUES_CAP
        }),
        prisma.hospitalityVenue.count({ where: shelf })
    ]);
    if (rows.length === 0) return null;
    const venues = rows.map((row) => asReportVenue(row, input.zone));
    const reports: SalesReport[] = [];
    for (let i = 0; i < venues.length; i += AT_ONCE) {
        reports.push(
            ...(await Promise.all(
                venues.slice(i, i + AT_ONCE).map((venue) => salesReport(venue, input, now))
            ))
        );
    }
    return allVenues(reports, count - rows.length);
}

/**
 * What the reports screen asks for: one venue's report, or - when the manager
 * picked "All venues" and there is more than one - every venue's, and the
 * venues to pick from either way.
 */
export async function readReports(
    input: ReportInput,
    now: Date = new Date(),
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<{ report: SalesReport | null; all: AllVenuesReport | null; venues: VenueChoice[] }> {
    const venues = await venueChoices(shelf);
    if (input.all && venues.length > 1)
        return { report: null, all: await readAllVenues(input, now, shelf), venues };
    return { report: await readReport(input, now, shelf), all: null, venues };
}
