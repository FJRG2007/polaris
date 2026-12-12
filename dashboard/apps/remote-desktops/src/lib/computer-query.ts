/**
 * How one page of the computer list is asked of the database: the filter, the
 * order and the keyset that continues after the last row shown. Pure, so the
 * tests read exactly what Postgres is sent; `computers.ts` runs it.
 *
 * Every order ends in the name and then the id, so it is total and a page never
 * repeats or skips a row. "Last used" puts never-used computers last both ways.
 */

import { NO_GROUP } from "../model/groups";
import { PROTOCOLS, type ComputerQuery, type ComputerSort } from "../model/computers";

/** The most shared computers one person's list is drawn from. */
export const MAX_SHARED = 10_000;

type Where = Record<string, unknown>;
type Direction = "asc" | "desc";

interface SortKey {
    /** The column, as Prisma names it. */
    readonly field: string;
    readonly nullable?: boolean;
    readonly date?: boolean;
}

const KEYS: Readonly<Record<ComputerSort, readonly SortKey[]>> = {
    name: [{ field: "name" }, { field: "id" }],
    protocol: [{ field: "protocol" }, { field: "name" }, { field: "id" }],
    address: [{ field: "host" }, { field: "name" }, { field: "id" }],
    lastUsed: [
        { field: "lastUsedAt", nullable: true, date: true },
        { field: "name" },
        { field: "id" }
    ]
};

/** A cursor's values: one per sort key, in order. Strings, ISO dates or null. */
type CursorValues = (string | null)[];

export interface ListScope {
    readonly manager: boolean;
    /** The caller's role sees every computer on the open shelf; a manager's does. */
    readonly seesAll?: boolean;
    /** On the personal shelf: organizations' computers handed to this person
     *  while they are not on that organization's roster. */
    readonly guestIds?: readonly string[];
    readonly userId: string;
    /** The open shelf's organization; null is the caller's personal shelf. */
    readonly orgId: string | null;
    /** The computers shared with this person, by id. */
    readonly sharedIds: readonly string[];
    /** The group filter, resolved to the group and the groups inside it; null when it is not narrowing by a group. */
    readonly groupIds?: readonly string[] | null;
}

/** The query as this person may ask it: the address is an administrator's. */
export function effectiveQuery(query: ComputerQuery, manager: boolean): ComputerQuery {
    if (manager) return query;
    return { ...query, access: "all", sort: query.sort === "address" ? "name" : query.sort };
}

/** The `where` of one page, before the keyset. */
export function computerWhere(query: ComputerQuery, scope: ListScope): Where {
    // Only the open shelf's computers: null is personal, and every computer
    // added before shelves existed.
    const and: Where[] =
        scope.orgId === null && scope.guestIds && scope.guestIds.length > 0
            ? [{ OR: [{ orgId: null }, { id: { in: [...scope.guestIds] } }] }]
            : [{ orgId: scope.orgId }];
    const search = query.search.trim();
    if (search) {
        const term = search.toLowerCase();
        const any: Where[] = [{ name: { contains: search, mode: "insensitive" } }];
        if (scope.manager) any.push({ host: { contains: search, mode: "insensitive" } });
        const protocols = PROTOCOLS.filter((protocol) => protocol.includes(term));
        if (protocols.length > 0) any.push({ protocol: { in: protocols } });
        and.push({ OR: any });
    }
    if (query.protocol !== "all") and.push({ protocol: query.protocol });
    if (query.used === "used") and.push({ lastUsedAt: { not: null } });
    if (query.used === "never") and.push({ lastUsedAt: null });
    // The same rule as the card's `storedSignIn`: SSH opens a Polaris server's own
    // terminal, and a sign-in this person saved for themselves counts as saved.
    const ownSaved = { savedLogins: { some: { userId: scope.userId } } };
    if (query.signIn === "saved")
        and.push({ OR: [{ protocol: "ssh" }, { encryptedSecret: { not: null } }, ownSaved] });
    if (query.signIn === "own") {
        and.push(
            { protocol: { not: "ssh" } },
            { encryptedSecret: null },
            { savedLogins: { none: { userId: scope.userId } } }
        );
    }
    if (query.group === NO_GROUP) and.push({ groupId: null });
    else if (scope.groupIds) and.push({ groupId: { in: [...scope.groupIds] } });
    if (scope.manager && query.access === "mine") and.push({ createdById: scope.userId });
    const where: Where = {};
    // Someone who is not an administrator sees only what is shared with them.
    if (!(scope.seesAll ?? scope.manager) || query.access === "shared")
        where.id = { in: [...scope.sharedIds] };
    if (and.length > 0) where.AND = and;
    return where;
}

/** The `orderBy` of one page. */
export function computerOrder(sort: ComputerSort, direction: Direction): Where[] {
    return KEYS[sort].map((key) => ({
        [key.field]: key.nullable ? { sort: direction, nulls: "last" } : direction
    }));
}

/**
 * The rows strictly after the cursor in this order: for each key, the earlier
 * keys equal and this one past it. A null in a nulls-last column has nothing
 * past it at its own level, only rows tied on it and later by the next keys.
 */
export function keysetAfter(sort: ComputerSort, direction: Direction, values: CursorValues): Where {
    const keys = KEYS[sort];
    const past = direction === "asc" ? "gt" : "lt";
    const branches: Where[] = [];
    keys.forEach((key, index) => {
        const value = values[index] ?? null;
        const tied = keys
            .slice(0, index)
            .map((earlier, at) => ({ [earlier.field]: typed(earlier, values[at] ?? null) }));
        if (value === null) return;
        const beyond: Where = { [key.field]: { [past]: typed(key, value) } };
        const step = key.nullable ? { OR: [beyond, { [key.field]: null }] } : beyond;
        branches.push(tied.length > 0 ? { AND: [...tied, step] } : step);
    });
    return { OR: branches };
}

function typed(key: SortKey, value: string | null): string | Date | null {
    if (value === null) return null;
    return key.date ? new Date(value) : value;
}

/** The values a row is continued after, read from the selected columns. */
export function cursorValues(sort: ComputerSort, row: Record<string, unknown>): CursorValues {
    return KEYS[sort].map((key) => {
        const value = row[key.field];
        if (value === null || value === undefined) return null;
        return value instanceof Date ? value.toISOString() : String(value);
    });
}

/** An opaque cursor: the sort it belongs to and its values. */
export function encodeCursor(
    sort: ComputerSort,
    direction: Direction,
    values: CursorValues
): string {
    return Buffer.from(JSON.stringify({ s: sort, d: direction, v: values }), "utf8").toString(
        "base64url"
    );
}

/**
 * A cursor's values, or null when it is not one, or belongs to another order
 * (the list starts over rather than continuing somewhere wrong).
 */
export function decodeCursor(
    cursor: string,
    sort: ComputerSort,
    direction: Direction
): CursorValues | null {
    try {
        const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
            s?: unknown;
            d?: unknown;
            v?: unknown;
        };
        if (parsed.s !== sort || parsed.d !== direction || !Array.isArray(parsed.v)) return null;
        const keys = KEYS[sort];
        if (parsed.v.length !== keys.length) return null;
        const values = parsed.v as unknown[];
        const valid = values.every((value, index) => {
            const key = keys[index]!;
            if (value === null) return key.nullable === true;
            if (typeof value !== "string" || value.length > 300) return false;
            return !key.date || !Number.isNaN(Date.parse(value));
        });
        return valid ? (values as CursorValues) : null;
    } catch {
        return null;
    }
}
