/**
 * The guest menu migration only adds: two nullable translation columns, the
 * venue's switch (off, so no install publishes a menu on its update) and its
 * link with the index that keeps it unique, each guarded so a second run is a
 * no-op. The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000100_hospitality_public_menu/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality public menu migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(5);
        for (const statement of statements) {
            expect(statement).toMatch(/^(ALTER TABLE "Hospitality(Category|Product|Venue)" ADD COLUMN IF NOT EXISTS|CREATE UNIQUE INDEX IF NOT EXISTS)/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("leaves every existing venue's menu off, and every product and category untranslated", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "menuEnabled" BOOLEAN NOT NULL DEFAULT false;');
        expect(sql).toContain('"HospitalityCategory" ADD COLUMN IF NOT EXISTS "translations" JSONB;');
        expect(sql).toContain('"HospitalityProduct" ADD COLUMN IF NOT EXISTS "translations" JSONB;');
        expect(schema).toMatch(/menuEnabled\s+Boolean\s+@default\(false\)/);
        expect(schema.match(/translations\s+Json\?/g)?.length).toBeGreaterThanOrEqual(2);
    });

    it("keeps a venue's link unique, as the schema declares", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "menuSlug" TEXT;');
        expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityVenue_menuSlug_key" ON "HospitalityVenue"("menuSlug");');
        expect(schema).toMatch(/menuSlug\s+String\?\s+@unique/);
    });
});
