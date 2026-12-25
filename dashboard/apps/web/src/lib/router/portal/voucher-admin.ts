/**
 * The staff's table of access codes: one page of it at a time, searched, cut and
 * sorted in the database, and the actions on many codes at once.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import type { RosRecord } from "../equipment/routeros";
import {
    normalizeCode,
    voucherBulkSchema,
    voucherListSchema,
    type VoucherCut,
    type VoucherSort
} from "./schema";
import {
    dropUsers,
    PortalRefusal,
    portalTarget,
    recordUsage,
    viewOf,
    type PortalTarget,
    type UsageRow,
    type VoucherView
} from "./service";

type Where = Prisma.RouterPortalVoucherWhereInput;

const DAY = 86_400_000;

/** Columns that can be empty: empty ones sort last, both ways. */
const NULLABLE = new Set<VoucherSort>(["assignedName", "usedSeconds", "usedBytes"]);

function statusWhere(status: VoucherCut["status"], now: Date): Where[] {
    if (status === "all") return [];
    if (status === "revoked") return [{ revokedAt: { not: null } }];
    if (status === "expired") return [{ revokedAt: null, expiresAt: { lte: now } }];
    const standing: Where = { revokedAt: null, expiresAt: { gt: now } };
    if (status === "spent") return [standing, { spentAt: { not: null } }];
    const live: Where[] = [standing, { spentAt: null }];
    if (status === "scheduled") return [...live, { startsAt: { gt: now } }];
    return [
        ...live,
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { firstUsedAt: status === "used" ? { not: null } : null }
    ];
}

function searchWhere(query: string): Where[] {
    if (!query) return [];
    const has = (value: string) => ({ contains: value, mode: "insensitive" as const });
    const any: Where[] = [
        { assignedName: has(query) },
        { assignedContact: has(query) },
        { label: has(query) }
    ];
    const code = normalizeCode(query);
    if (/^[A-Z0-9]+$/.test(code)) any.push({ code: has(code) });
    // A phone is stored without the spaces and dashes it is typed with.
    const digits = query.replace(/[\s().-]/g, "");
    if (digits !== query && /^\+?\d{3,}$/.test(digits)) any.push({ assignedContact: has(digits) });
    return [{ OR: any }];
}

type SortValue = string | number | bigint | Date | null;

function encodeCursor(value: SortValue, id: string): string {
    const text =
        value === null ? null : value instanceof Date ? value.toISOString() : String(value);
    return Buffer.from(JSON.stringify([text, id])).toString("base64url");
}

/** The last row of the page before, or null when the cursor is not one for this order. */
function decodeCursor(cursor: string, sort: VoucherSort): { value: SortValue; id: string } | null {
    try {
        const [text, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (typeof id !== "string") return null;
        if (text === null) return NULLABLE.has(sort) ? { value: null, id } : null;
        if (typeof text !== "string") return null;
        if (sort === "expiresAt" || sort === "createdAt") {
            const date = new Date(text);
            return Number.isNaN(date.getTime()) ? null : { value: date, id };
        }
        if (sort === "usedBytes") return { value: BigInt(text), id };
        if (sort === "devices" || sort === "usedSeconds")
            return Number.isFinite(Number(text)) ? { value: Number(text), id } : null;
        return { value: text, id };
    } catch {
        return null;
    }
}

/** The rows after that one, in the order asked. */
function afterWhere(cut: VoucherCut, cursor: string | null): Where[] {
    const last = cursor ? decodeCursor(cursor, cut.sort) : null;
    if (!last) return [];
    const op = cut.direction === "asc" ? "gt" : "lt";
    const beyond = { id: { [op]: last.id } };
    if (last.value === null) return [{ [cut.sort]: null, ...beyond }];
    const any: Where[] = [
        { [cut.sort]: { [op]: last.value } },
        { [cut.sort]: last.value, ...beyond }
    ];
    if (NULLABLE.has(cut.sort)) any.push({ [cut.sort]: null });
    return [{ OR: any }];
}

/** What the router knows now about these codes; null when it cannot be asked. */
async function readRouter(
    target: PortalTarget | null
): Promise<{ users: RosRecord[]; active: RosRecord[] } | null> {
    if (!target) return null;
    try {
        const [users, active] = await Promise.all([
            target.router.list("/ip/hotspot/user"),
            target.router.list("/ip/hotspot/active")
        ]);
        return { users, active };
    } catch {
        return null;
    }
}

export async function listVoucherPage(
    input: unknown,
    now: Date = new Date()
): Promise<{ items: VoucherView[]; next: string | null }> {
    const { r, n, query, filter, cursor, limit } = voucherListSchema.parse(input);
    const order = NULLABLE.has(filter.sort)
        ? { sort: filter.direction, nulls: "last" as const }
        : filter.direction;
    const found = await prisma.routerPortalVoucher.findMany({
        where: {
            routerId: r,
            networkId: n,
            AND: [
                ...statusWhere(filter.status, now),
                ...searchWhere(query),
                ...afterWhere(filter, cursor)
            ]
        },
        orderBy: [{ [filter.sort]: order }, { id: filter.direction }],
        take: limit + 1
    });
    const rows = found.slice(0, limit);
    const last = rows[rows.length - 1];
    // Read before the usage below moves the values the next page starts after.
    const next = found.length > limit && last ? encodeCursor(last[filter.sort], last.id) : null;
    const target = rows.length ? await portalTarget(r, n) : null;
    const router = await readRouter(target);
    if (router) await recordUsage(rows, router.users, now);
    const online = new Map<string, number>();
    for (const one of router?.active ?? [])
        if (one.server === target?.server && one.user)
            online.set(one.user, (online.get(one.user) ?? 0) + 1);
    return {
        items: rows.map((row) => viewOf(row, now, router ? (online.get(row.code) ?? 0) : null)),
        next
    };
}

/** Takes the codes' users off the router. The record is what counts: the sweep cleans the rest. */
async function disconnect(
    r: string,
    n: string,
    rows: readonly (UsageRow & { code: string })[],
    now: Date
): Promise<void> {
    const target = await portalTarget(r, n);
    if (!target) return;
    try {
        const users = await target.router.list("/ip/hotspot/user");
        await recordUsage(rows, users, now);
        await dropUsers(target.router, target.server, new Set(rows.map((row) => row.code)), users);
    } catch (error) {
        console.error("polaris: captive portal codes could not be taken off the router:", error);
    }
}

/** One action over the chosen codes of one network. Returns how many it changed. */
export async function bulkVouchers(input: unknown, now: Date = new Date()): Promise<number> {
    const bulk = voucherBulkSchema.parse(input);
    const where = { id: { in: bulk.ids }, routerId: bulk.r, networkId: bulk.n };
    const rows = await prisma.routerPortalVoucher.findMany({ where });
    if (rows.length === 0) throw new PortalRefusal("gone");
    switch (bulk.op) {
        case "revoke": {
            const changed = await prisma.routerPortalVoucher.updateMany({
                where: { ...where, revokedAt: null },
                data: { revokedAt: now }
            });
            await disconnect(bulk.r, bulk.n, rows, now);
            return changed.count;
        }
        case "delete": {
            await disconnect(bulk.r, bulk.n, rows, now);
            return (await prisma.routerPortalVoucher.deleteMany({ where })).count;
        }
        case "extend": {
            // Codes issued together end together, so this is a few statements, not one per code.
            const groups = new Map<number, string[]>();
            for (const row of rows) {
                if (row.revokedAt) continue;
                const end = row.expiresAt.getTime();
                groups.set(end, [...(groups.get(end) ?? []), row.id]);
            }
            const changed = await prisma.$transaction(
                [...groups].map(([end, ids]) =>
                    prisma.routerPortalVoucher.updateMany({
                        where: { id: { in: ids }, revokedAt: null },
                        data: {
                            expiresAt: new Date(Math.max(end, now.getTime()) + bulk.days * DAY)
                        }
                    })
                )
            );
            return changed.reduce((total, one) => total + one.count, 0);
        }
        default: {
            const data = {
                ...(bulk.op === "assign" ? {} : { label: bulk.label }),
                ...(bulk.op === "note"
                    ? {}
                    : {
                          assignedName: bulk.assignedName || null,
                          assignedContact: bulk.assignedContact || null
                      })
            };
            return (await prisma.routerPortalVoucher.updateMany({ where, data })).count;
        }
    }
}
