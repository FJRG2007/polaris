/**
 * The migration for a category's selling hours only adds one nullable column,
 * null being always - what every existing category already is - guarded so a
 * second run is a no-op. The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290207000600_hospitality_category_schedule/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality category schedule migration", () => {
    it("only adds a nullable column, safe to run twice", () => {
        expect(statements).toEqual(['ALTER TABLE "HospitalityCategory" ADD COLUMN IF NOT EXISTS "schedule" JSONB']);
        for (const statement of statements) expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
    });

    it("is declared on the category model", () => {
        const model = schema.slice(schema.indexOf("model HospitalityCategory {"), schema.indexOf("model HospitalityModifierSet {"));
        expect(model).toMatch(/schedule\s+Json\?/);
    });
});
