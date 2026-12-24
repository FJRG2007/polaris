/**
 * The migration for a product's hours in one area only adds one nullable
 * column, null being "whenever the product itself is sold" - what every
 * existing area override already means - guarded so a second run is a no-op.
 * The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290208000500_hospitality_area_schedule/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality area schedule migration", () => {
    it("only adds a nullable column, safe to run twice", () => {
        expect(statements).toEqual(['ALTER TABLE "HospitalityAreaOverride" ADD COLUMN IF NOT EXISTS "schedule" JSONB']);
        for (const statement of statements) expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
    });

    it("is declared on the area override model", () => {
        const model = schema.slice(schema.indexOf("model HospitalityAreaOverride {"), schema.indexOf("model HospitalityStation {"));
        expect(model).toMatch(/schedule\s+Json\?/);
    });
});
