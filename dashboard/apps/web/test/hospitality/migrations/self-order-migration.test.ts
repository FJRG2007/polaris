/**
 * The self-order migration only adds: the venue's two switches (ordering off,
 * a waiter's OK on, so no install takes guest orders on its update), each
 * table's ordering link with the index that keeps it unique, and the guest
 * rounds and calls, each guarded so a second run is a no-op. The schema
 * declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125001000_hospitality_self_order/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality self-order migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(11);
        for (const statement of statements) {
            expect(statement).toMatch(/^(ALTER TABLE "Hospitality(Venue|Table)" ADD COLUMN IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|CREATE TABLE IF NOT EXISTS "HospitalityGuest(Round|Call)")/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("leaves every venue taking no orders from the table, with a waiter's OK when it does", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "selfOrderEnabled" BOOLEAN NOT NULL DEFAULT false;');
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "selfOrderApproval" BOOLEAN NOT NULL DEFAULT true;');
        expect(schema).toMatch(/selfOrderEnabled\s+Boolean\s+@default\(false\)/);
        expect(schema).toMatch(/selfOrderApproval\s+Boolean\s+@default\(true\)/);
    });

    it("keeps a table's link unique, and makes the rounds and calls the schema declares", () => {
        expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityTable_orderToken_key" ON "HospitalityTable"("orderToken");');
        expect(schema).toMatch(/orderToken\s+String\?\s+@unique/);
        for (const model of ["HospitalityGuestRound", "HospitalityGuestCall"]) {
            expect(schema).toContain(`model ${model} {`);
            expect(sql).toContain(`CONSTRAINT "${model}_pkey" PRIMARY KEY ("id")`);
        }
        expect(sql).toContain('"HospitalityGuestRound_venueId_status_createdAt_idx"');
    });
});
