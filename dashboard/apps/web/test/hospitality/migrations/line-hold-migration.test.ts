/**
 * "Send later" on an order line only adds one column whose default leaves
 * every existing line behaving as it did (not held), guarded so a second run
 * is a no-op. The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290208000400_hospitality_line_hold/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality line hold migration", () => {
    it("only adds a column, safe to run twice", () => {
        expect(statements).toEqual(['ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "held" BOOLEAN NOT NULL DEFAULT false']);
        for (const statement of statements) expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
    });

    it("is declared by the schema with the same default", () => {
        expect(schema).toMatch(/held\s+Boolean\s+@default\(false\)/);
    });
});
