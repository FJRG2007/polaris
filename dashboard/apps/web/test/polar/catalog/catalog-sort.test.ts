/**
 * Sorting the catalog happens in the database, across every page: the rows
 * that know a column come first in its order, the ones that do not come after,
 * and a page that ends between the two picks up the unknown rows from the top.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { firstDirection, nextSort } from "@/components/polar/model-market-table";
import {
    decodeSortCursor,
    encodeSortCursor,
    marketSearchSchema,
    sortAfterWhere,
    sortKnownWhere
} from "@/lib/marketplace/search";

interface Row {
    id: string;
    priceIn: number | null;
    license: string;
}

let table: Row[] = [];

/** A small stand-in for the queries `searchSorted` makes: equality, gt/lt, NOT, AND/OR. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, value]) => {
        if (key === "AND")
            return (value as Record<string, unknown>[]).every((part) => matches(row, part));
        if (key === "OR")
            return (value as Record<string, unknown>[]).some((part) => matches(row, part));
        if (key === "NOT") return !matches(row, value as Record<string, unknown>);
        const cell = row[key];
        if (value !== null && typeof value === "object") {
            const ops = value as Record<string, unknown>;
            if ("gt" in ops) return cell !== null && (cell as number) > (ops.gt as number);
            if ("lt" in ops) return cell !== null && (cell as number) < (ops.lt as number);
            return true;
        }
        return cell === value;
    });
}

function order(rows: Row[], orderBy: unknown): Row[] {
    const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]) as Record<string, "asc" | "desc">[];
    return [...rows].sort((a, b) => {
        for (const key of keys) {
            const [field, dir] = Object.entries(key)[0]!;
            const x = a[field as keyof Row] as number | string;
            const y = b[field as keyof Row] as number | string;
            if (x === y) continue;
            return (x < y ? -1 : 1) * (dir === "asc" ? 1 : -1);
        }
        return 0;
    });
}

vi.mock("@polaris/db", () => ({
    prisma: {
        modelMarketEntry: {
            findMany: async ({
                where,
                orderBy,
                take
            }: {
                where: Record<string, unknown>;
                orderBy: unknown;
                take: number;
            }) =>
                order(
                    table.filter((row) =>
                        matches(row as unknown as Record<string, unknown>, where)
                    ),
                    orderBy
                ).slice(0, take)
        }
    }
}));

const { searchMarket } = await import("@/lib/marketplace/refresh");

async function all(
    sort: { by: "priceIn" | "license"; dir: "asc" | "desc" },
    take: number
): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
        const result = await searchMarket(marketSearchSchema.parse({ sort, take, cursor }));
        seen.push(...result.items.map((item) => item.id));
        cursor = result.nextCursor;
        if (!cursor) break;
    }
    return seen;
}

beforeEach(() => {
    table = [
        { id: "a", priceIn: 3, license: "mit" },
        { id: "b", priceIn: null, license: "" },
        { id: "c", priceIn: 1, license: "apache-2.0" },
        { id: "d", priceIn: 3, license: "" },
        { id: "e", priceIn: null, license: "mit" },
        { id: "f", priceIn: 2, license: "" }
    ];
});

describe("sorted pages", () => {
    it("walks every row once, known values in order and unknown ones last", async () => {
        expect(await all({ by: "priceIn", dir: "asc" }, 2)).toEqual(["c", "f", "a", "d", "b", "e"]);
        expect(await all({ by: "priceIn", dir: "desc" }, 2)).toEqual([
            "a",
            "d",
            "f",
            "c",
            "b",
            "e"
        ]);
    });

    it("pages that end on the last known row still return every unknown one", async () => {
        expect(await all({ by: "priceIn", dir: "asc" }, 4)).toEqual(["c", "f", "a", "d", "b", "e"]);
        expect(await all({ by: "priceIn", dir: "asc" }, 3)).toEqual(["c", "f", "a", "d", "b", "e"]);
    });

    it("treats an empty word as unknown", async () => {
        expect(await all({ by: "license", dir: "asc" }, 2)).toEqual(["c", "a", "e", "b", "d", "f"]);
    });
});

describe("the sort's pieces", () => {
    it("accepts a known column and refuses any other", () => {
        expect(marketSearchSchema.parse({ sort: { by: "context", dir: "desc" } }).sort).toEqual({
            by: "context",
            dir: "desc"
        });
        expect(() => marketSearchSchema.parse({ sort: { by: "password", dir: "asc" } })).toThrow();
    });

    it("round-trips a cursor and drops one it did not write", () => {
        const cursor = { k: 1 as const, v: 2.5, id: "models.dev:x/y" };
        expect(decodeSortCursor(encodeSortCursor(cursor))).toEqual(cursor);
        expect(decodeSortCursor("models.dev:x/y")).toBeNull();
        expect(decodeSortCursor('{"k":1}')).toBeNull();
    });

    it("splits known from unknown by null for numbers and empty for words", () => {
        expect(sortKnownWhere("priceIn", false)).toEqual({ priceIn: null });
        expect(sortKnownWhere("license", false)).toEqual({ license: "" });
        expect(
            sortAfterWhere({ by: "released", dir: "desc" }, { k: 1, v: 0, id: "x" })
        ).toMatchObject({
            AND: [
                { NOT: { releasedAt: null } },
                {
                    OR: [
                        { releasedAt: { lt: new Date(0) } },
                        { releasedAt: new Date(0), id: { gt: "x" } }
                    ]
                }
            ]
        });
    });

    it("a header sorts, flips, then returns to the default order", () => {
        expect(firstDirection("priceIn")).toBe("asc");
        expect(firstDirection("context")).toBe("desc");
        const first = nextSort(null, "context");
        expect(first).toEqual({ by: "context", dir: "desc" });
        const flipped = nextSort(first, "context");
        expect(flipped).toEqual({ by: "context", dir: "asc" });
        expect(nextSort(flipped, "context")).toBeNull();
        expect(nextSort(flipped, "name")).toEqual({ by: "name", dir: "asc" });
    });
});
