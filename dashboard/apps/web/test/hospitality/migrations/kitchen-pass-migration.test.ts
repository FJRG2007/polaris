/**
 * The pass and pickup alert migration only adds: one nullable column and two
 * tables, each guarded so a second run is a no-op, nothing dropped, altered
 * or backfilled - an install that updates keeps every order and line as it
 * was. The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290123000100_hospitality_kitchen_pass/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality kitchen pass migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        for (const statement of statements) {
            expect(statement).toMatch(/^(ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS|CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS)/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("adds the served time as nullable, so every existing line reads as never served", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "servedAt" TIMESTAMP(3);');
        expect(schema).toMatch(/servedAt\s+DateTime\?/);
    });

    it("declares in the schema the two tables it makes", () => {
        for (const table of ["HospitalityStationMessage", "HospitalityPickupPush"]) {
            expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
            expect(schema).toContain(`model ${table} {`);
        }
        expect(sql).toContain('"HospitalityPickupPush_orderId_endpoint_key"');
        expect(schema).toContain("@@unique([orderId, endpoint])");
    });
});
