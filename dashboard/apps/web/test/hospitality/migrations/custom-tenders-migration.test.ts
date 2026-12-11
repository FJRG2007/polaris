/**
 * Tips became a venue setting. Every venue that existed before offered a 5%
 * and a 10% tip at payment, and must keep doing so; a venue created after
 * starts with tips off. The migration is additive and safe to run twice: a
 * second run must never switch back on the tips a venue has since turned off.
 *
 * No PostgreSQL here: the statements are run against a small model of what
 * ADD COLUMN IF NOT EXISTS and ALTER COLUMN SET DEFAULT do to a table.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290116000000_hospitality_custom_tenders/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

type Value = boolean | number | number[] | null;
type Table = { columns: Map<string, Value>; rows: Array<Map<string, Value>> };

function literal(text: string | undefined): Value {
    if (text === undefined) return null;
    if (text === "true" || text === "false") return text === "true";
    const array = /^ARRAY\[([\d,\s]*)\]/.exec(text);
    if (array) return array[1]!.split(",").map((x) => Number(x.trim()));
    return Number(text);
}

/** Applies the migration's statements the way PostgreSQL would; anything else fails the test. */
function run(tables: Record<string, Table>) {
    for (const s of statements) {
        const add = /^ALTER TABLE "(\w+)" ADD COLUMN IF NOT EXISTS "(\w+)" [\w[\]]+(?: NOT NULL)?(?: DEFAULT (.+))?$/.exec(s);
        const setDefault = /^ALTER TABLE "(\w+)" ALTER COLUMN "(\w+)" SET DEFAULT (.+)$/.exec(s);
        if (add) {
            const table = tables[add[1]!]!;
            if (table.columns.has(add[2]!)) continue;
            const value = literal(add[3]);
            table.columns.set(add[2]!, value);
            for (const row of table.rows) row.set(add[2]!, value);
        } else if (setDefault) {
            const table = tables[setDefault[1]!]!;
            expect(table.columns.has(setDefault[2]!)).toBe(true);
            table.columns.set(setDefault[2]!, literal(setDefault[3]));
        } else {
            throw new Error(`unexpected statement: ${s}`);
        }
    }
}

function insert(table: Table, values: Record<string, Value> = {}) {
    const row = new Map(table.columns);
    for (const [k, v] of Object.entries(values)) row.set(k, v);
    table.rows.push(row);
    return row;
}

describe("the custom tenders migration", () => {
    it("only adds: no drop, delete, update or truncate outside the comments", () => {
        for (const s of statements) expect(s).toMatch(/^ALTER TABLE "Hospitality(Venue|Refund)" (ADD COLUMN IF NOT EXISTS|ALTER COLUMN "\w+" SET DEFAULT)/);
        expect(statements.join("\n")).not.toMatch(/\bDROP\b|\bDELETE\b|\bUPDATE\b|\bTRUNCATE\b/i);
    });

    it("keeps tips on at 5% and 10% for venues that existed, off for new ones, and survives a second run", () => {
        const venue: Table = { columns: new Map([["id", null]]), rows: [] };
        const refund: Table = { columns: new Map([["id", null]]), rows: [] };
        const tables = { HospitalityVenue: venue, HospitalityRefund: refund };
        const before = insert(venue);
        const oldRefund = insert(refund);
        run(tables);
        expect(before.get("tipsEnabled")).toBe(true);
        expect(before.get("tipPercents")).toEqual([5, 10]);
        expect(before.get("tenders")).toBeNull();
        expect(oldRefund.get("tip")).toBe(0);
        const created = insert(venue);
        expect(created.get("tipsEnabled")).toBe(false);
        expect(created.get("tipPercents")).toEqual([5, 10, 15]);
        // The venue turns tips off; the migration runs again.
        before.set("tipsEnabled", false);
        run(tables);
        expect(before.get("tipsEnabled")).toBe(false);
        expect(insert(venue).get("tipsEnabled")).toBe(false);
    });

    it("ends with the defaults the schema declares, so the schema and the database agree", () => {
        expect(schema).toMatch(/tipsEnabled\s+Boolean @default\(false\)/);
        expect(schema).toMatch(/tipPercents\s+Int\[\]\s+@default\(\[5, 10, 15\]\)/);
        expect(schema).toMatch(/tip\s+Int\s+@default\(0\)/);
    });
});
