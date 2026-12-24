/**
 * Remote desktops' list query: what the search and each filter ask of the
 * database, and that paging by keyset walks every order - names tied,
 * never-used computers last both ways - without repeating or skipping a row.
 * The `where` and `orderBy` built here are run against a small in-memory
 * reading of Prisma's filter language, so the walk is the database's walk.
 */

import { describe, expect, it } from "vitest";
import * as query from "@polaris-app/remote-desktops/src/lib/computer-query";
import { COMPUTER_SORTS, computerQuerySchema, filtersActive, DEFAULT_FILTERS } from "@polaris-app/remote-desktops/src/model/computers";

type Row = Record<string, unknown>;

/** Enough of Prisma's `where` for what computer-query builds. */
function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, condition]) => {
        if (key === "AND") return (condition as Row[]).every((part) => matches(row, part));
        if (key === "OR") return (condition as Row[]).some((part) => matches(row, part));
        const value = row[key];
        if (condition === null) return value === null;
        if (condition instanceof Date || typeof condition !== "object") return same(value, condition);
        return Object.entries(condition as Row).every(([op, operand]) => {
            if (op === "mode") return true;
            if (op === "some") return (value as Row[]).some((related) => matches(related, operand as Row));
            if (op === "none") return !(value as Row[]).some((related) => matches(related, operand as Row));
            if (op === "not") return operand === null ? value !== null : !same(value, operand);
            if (op === "in") return (operand as unknown[]).includes(value);
            if (op === "contains") return String(value).toLowerCase().includes(String(operand).toLowerCase());
            if (value === null) return false;
            const order = compare(value, operand);
            return op === "gt" ? order > 0 : op === "lt" ? order < 0 : false;
        });
    });
}

function same(left: unknown, right: unknown): boolean {
    if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime();
    return left === right;
}

function compare(left: unknown, right: unknown): number {
    if (left instanceof Date && right instanceof Date) return left.getTime() - right.getTime();
    return String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0;
}

function sortRows(rows: Row[], orderBy: Row[]): Row[] {
    return [...rows].sort((a, b) => {
        for (const part of orderBy) {
            const [field, spec] = Object.entries(part)[0]!;
            const direction = typeof spec === "string" ? spec : (spec as { sort: string }).sort;
            const left = a[field];
            const right = b[field];
            if (left === null || right === null) {
                if (left === right) continue;
                return left === null ? 1 : -1; // nulls last, both ways
            }
            const order = compare(left, right);
            if (order !== 0) return direction === "asc" ? order : -order;
        }
        return 0;
    });
}

function findMany(rows: Row[], args: { where: Row; orderBy: Row[]; take: number }): Row[] {
    return sortRows(rows.filter((row) => matches(row, args.where)), args.orderBy).slice(0, args.take);
}

const id = (n: number) => `0190b9f6-0000-7000-8000-${String(n).padStart(12, "0")}`;

const GROUP_A = "0190b9f6-1111-7000-8000-00000000000a";
const GROUP_B = "0190b9f6-1111-7000-8000-00000000000b";

/** Ties on every column a list sorts by, and half the computers never used. */
const ROWS: Row[] = Array.from({ length: 23 }, (_, index) => ({
    id: id(index + 1),
    name: ["Reception", "Design", "Accounts", "Lab"][index % 4],
    protocol: ["rdp", "vnc", "ssh"][index % 3],
    host: index % 3 === 2 ? "" : `10.0.0.${index % 5}`,
    encryptedSecret: index % 2 === 0 ? new Uint8Array([1]) : null,
    createdById: index % 4 === 0 ? "me" : "other",
    // Sign-ins people saved for themselves: one of mine, one of someone else's.
    savedLogins: index === 3 ? [{ userId: "me" }] : index === 7 ? [{ userId: "other" }] : [],
    lastUsedAt: index % 2 === 0 ? null : new Date(Date.UTC(2026, 0, 1 + (index % 4))),
    // Every one personal, as every computer added before shelves existed.
    orgId: null,
    // Filed in one of two groups, or in none.
    groupId: index % 3 === 0 ? GROUP_A : index % 5 === 0 ? GROUP_B : null
}));

const MANAGER = { manager: true, userId: "me", orgId: null as string | null, sharedIds: [] as string[] };

function walk(sort: (typeof COMPUTER_SORTS)[number], direction: "asc" | "desc", pageSize: number): string[] {
    const asked = computerQuerySchema.parse({ sort, direction });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 100; guard += 1) {
        const where = query.computerWhere(asked, MANAGER);
        const after = cursor ? query.decodeCursor(cursor, sort, direction) : null;
        if (after) where.AND = [...((where.AND as Row[] | undefined) ?? []), query.keysetAfter(sort, direction, after)];
        const rows = findMany(ROWS, { where, orderBy: query.computerOrder(sort, direction), take: pageSize + 1 });
        const page = rows.slice(0, pageSize);
        seen.push(...page.map((row) => row.id as string));
        if (rows.length <= pageSize) return seen;
        cursor = query.encodeCursor(sort, direction, query.cursorValues(sort, page.at(-1)!));
    }
    throw new Error("the walk never ended");
}

describe("paging the computer list", () => {
    for (const sort of COMPUTER_SORTS) {
        for (const direction of ["asc", "desc"] as const) {
            it(`walks every computer once, in order, by ${sort} ${direction}`, () => {
                const whole = sortRows(ROWS, query.computerOrder(sort, direction)).map((row) => row.id as string);
                for (const size of [1, 4, 7, 50]) expect(walk(sort, direction, size)).toEqual(whole);
            });
        }
    }

    it("puts never-used computers last whichever way last used is sorted", () => {
        for (const direction of ["asc", "desc"] as const) {
            const order = sortRows(ROWS, query.computerOrder("lastUsed", direction));
            const firstNever = order.findIndex((row) => row.lastUsedAt === null);
            expect(order.slice(firstNever).every((row) => row.lastUsedAt === null)).toBe(true);
        }
    });

    it("starts over on a cursor that is not one, or belongs to another order", () => {
        const cursor = query.encodeCursor("name", "asc", ["Lab", id(4)]);
        expect(query.decodeCursor(cursor, "name", "asc")).toEqual(["Lab", id(4)]);
        expect(query.decodeCursor(cursor, "name", "desc")).toBeNull();
        expect(query.decodeCursor(cursor, "protocol", "asc")).toBeNull();
        expect(query.decodeCursor("not-a-cursor", "name", "asc")).toBeNull();
        expect(query.decodeCursor(query.encodeCursor("lastUsed", "asc", ["yesterday", "Lab", id(1)]), "lastUsed", "asc")).toBeNull();
        expect(query.decodeCursor(query.encodeCursor("name", "asc", [null, id(1)]), "name", "asc")).toBeNull();
    });
});

describe("filtering the computer list", () => {
    const ids = (asked: Record<string, unknown>, scope = MANAGER) =>
        findMany(ROWS, { where: query.computerWhere(computerQuerySchema.parse(asked), scope), orderBy: query.computerOrder("name", "asc"), take: 1000 })
            .map((row) => row.id as string)
            .sort();
    const expected = (keep: (row: Row) => boolean) =>
        ROWS.filter(keep)
            .map((row) => row.id as string)
            .sort();

    it("searches the name, the address and the protocol", () => {
        expect(ids({ search: "  recep " })).toEqual(expected((row) => row.name === "Reception"));
        expect(ids({ search: "10.0.0.3" })).toEqual(expected((row) => row.host === "10.0.0.3"));
        expect(ids({ search: "VNC" })).toEqual(expected((row) => row.protocol === "vnc"));
    });

    it("never searches the address for someone who cannot see it", () => {
        const shared = { manager: false, userId: "u2", orgId: null, sharedIds: ROWS.map((row) => row.id as string) };
        expect(ids({ search: "10.0.0.3" }, shared)).toEqual([]);
    });

    it("narrows by protocol, use, sign-in and whose", () => {
        expect(ids({ protocol: "ssh" })).toEqual(expected((row) => row.protocol === "ssh"));
        expect(ids({ used: "never" })).toEqual(expected((row) => row.lastUsedAt === null));
        expect(ids({ used: "used" })).toEqual(expected((row) => row.lastUsedAt !== null));
        const mineSaved = (row: Row) => (row.savedLogins as Row[]).some((login) => login.userId === "me");
        expect(ids({ signIn: "saved" })).toEqual(expected((row) => row.protocol === "ssh" || row.encryptedSecret !== null || mineSaved(row)));
        expect(ids({ signIn: "own" })).toEqual(expected((row) => row.protocol !== "ssh" && row.encryptedSecret === null && !mineSaved(row)));
        expect(ids({ signIn: "saved" })).toContain(id(4));
        expect(ids({ signIn: "own" })).toContain(id(8));
        expect(ids({ access: "mine" })).toEqual(expected((row) => row.createdById === "me"));
        const sharedIds = [id(2), id(5)];
        expect(ids({ access: "shared" }, { ...MANAGER, sharedIds })).toEqual(sharedIds);
    });

    it("keeps someone who is not an administrator to what is shared with them", () => {
        const scope = { manager: false, userId: "u2", orgId: null, sharedIds: [id(1), id(3)] };
        const asked = query.effectiveQuery(computerQuerySchema.parse({ access: "mine", sort: "address" }), false);
        expect(asked.sort).toBe("name");
        expect(asked.access).toBe("all");
        expect(ids({}, scope)).toEqual([id(1), id(3)]);
    });

    it("lists only the open shelf's computers, legacy ones under personal", () => {
        const ORG = "0190b9f6-0000-7000-8000-0000000000aa";
        const OTHER = "0190b9f6-0000-7000-8000-0000000000bb";
        const rows: Row[] = [
            ...ROWS,
            { ...ROWS[0]!, id: id(100), orgId: ORG },
            { ...ROWS[1]!, id: id(101), orgId: ORG },
            { ...ROWS[2]!, id: id(102), orgId: OTHER }
        ];
        const listed = (scope: typeof MANAGER, asked: Record<string, unknown> = {}) =>
            findMany(rows, { where: query.computerWhere(computerQuerySchema.parse(asked), scope), orderBy: query.computerOrder("name", "asc"), take: 1000 })
                .map((row) => row.id as string)
                .sort();
        expect(listed(MANAGER)).toEqual(expected(() => true));
        expect(listed({ ...MANAGER, orgId: ORG })).toEqual([id(100), id(101)]);
        expect(listed({ ...MANAGER, orgId: OTHER }, { search: ROWS[2]!.name as string })).toEqual([id(102)]);
        // A share never carries a computer onto another shelf.
        expect(listed({ manager: false, userId: "u2", orgId: null, sharedIds: [id(1), id(100)] })).toEqual([id(1)]);
        expect(listed({ manager: false, userId: "u2", orgId: ORG, sharedIds: [id(1), id(100)] })).toEqual([id(100)]);
    });

    it("narrows to the computers in no group, or in a group and the ones inside it", () => {
        expect(ids({ group: "none" })).toEqual(expected((row) => row.groupId === null));
        expect(ids({ group: GROUP_A }, { ...MANAGER, groupIds: [GROUP_A] })).toEqual(expected((row) => row.groupId === GROUP_A));
        expect(ids({ group: GROUP_A }, { ...MANAGER, groupIds: [GROUP_A, GROUP_B] })).toEqual(expected((row) => row.groupId !== null));
        // A group that is not on this shelf resolves to no ids and matches nothing.
        expect(ids({ group: GROUP_A }, { ...MANAGER, groupIds: [] })).toEqual([]);
        // Every computer is the default: no group clause at all.
        expect(ids({})).toEqual(expected(() => true));
    });

    it("counts a chosen group as narrowing the list, and refuses a group that is not an id", () => {
        expect(filtersActive({ ...DEFAULT_FILTERS, group: "none" })).toBe(true);
        expect(filtersActive({ ...DEFAULT_FILTERS, group: GROUP_A })).toBe(true);
        expect(computerQuerySchema.safeParse({ group: "reception" }).success).toBe(false);
    });

    it("tells a narrowed list from an untouched one", () => {
        expect(filtersActive(DEFAULT_FILTERS)).toBe(false);
        expect(filtersActive({ ...DEFAULT_FILTERS, search: "   " })).toBe(false);
        expect(filtersActive({ ...DEFAULT_FILTERS, protocol: "rdp" })).toBe(true);
        expect(filtersActive({ ...DEFAULT_FILTERS, used: "never" })).toBe(true);
    });

    it("refuses a query it does not know", () => {
        expect(computerQuerySchema.safeParse({ sort: "host" }).success).toBe(false);
        expect(computerQuerySchema.safeParse({ protocol: "telnet" }).success).toBe(false);
        expect(computerQuerySchema.safeParse({ search: "x".repeat(121) }).success).toBe(false);
    });
});
