/**
 * The migration for products priced at sale and categories kept in a
 * manager's order only adds two columns with defaults that leave every
 * existing product at its fixed price and every category best sellers first,
 * each guarded so a second run is a no-op. The schema declares what the SQL
 * makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125001500_hospitality_open_price_and_order/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality open price and order migration", () => {
    it("only adds columns, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(2);
        for (const statement of statements) {
            expect(statement).toMatch(/^ALTER TABLE "Hospitality(Product|Category)" ADD COLUMN IF NOT EXISTS/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("leaves every product at its fixed price and every category best sellers first", () => {
        expect(sql).toContain('ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "openPrice" BOOLEAN NOT NULL DEFAULT false;');
        expect(sql).toContain('ALTER TABLE "HospitalityCategory" ADD COLUMN IF NOT EXISTS "handOrdered" BOOLEAN NOT NULL DEFAULT false;');
        expect(schema).toMatch(/openPrice\s+Boolean\s+@default\(false\)/);
        expect(schema).toMatch(/handOrdered\s+Boolean\s+@default\(false\)/);
    });
});
