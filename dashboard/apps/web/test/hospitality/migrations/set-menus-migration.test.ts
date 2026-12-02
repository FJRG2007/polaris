/**
 * The set menus migration only adds: three columns, nullable or with a
 * default, each guarded so a second run is a no-op - an install that updates
 * keeps every product and line as it was, an ordinary product and a line not
 * chosen in a set menu. The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000300_hospitality_set_menus/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality set menus migration", () => {
    it("only adds columns, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(3);
        for (const statement of statements) {
            expect(statement).toMatch(/^ALTER TABLE "Hospitality(Product|OrderLine)" ADD COLUMN IF NOT EXISTS/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("leaves every existing product an ordinary one and every line a line of its own", () => {
        expect(sql).toContain('ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "setMenu" JSONB;');
        expect(sql).toContain('ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "setOf" UUID;');
        expect(sql).toContain(`ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "setName" TEXT NOT NULL DEFAULT '';`);
        expect(schema).toMatch(/setMenu\s+Json\?/);
        expect(schema).toMatch(/setOf\s+String\?\s+@db\.Uuid/);
        expect(schema).toMatch(/setName\s+String\s+@default\(""\)/);
    });

    it("says how to undo it", () => {
        expect(sql).toContain('--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "setMenu";');
        expect(sql).toContain('--   ALTER TABLE "HospitalityOrderLine" DROP COLUMN IF EXISTS "setOf";');
    });
});
