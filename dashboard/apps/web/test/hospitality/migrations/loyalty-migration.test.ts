/**
 * The customers and loyalty migration only adds: columns with a default or
 * none, three tables and their indexes, each guarded so a second run is a
 * no-op, nothing dropped, altered or backfilled - an install that updates
 * keeps every check as it was, with no customer and no reward, and its
 * program off. The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000900_hospitality_loyalty/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality loyalty migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        for (const statement of statements) {
            expect(statement).toMatch(/^(ALTER TABLE "Hospitality(Order|Venue)" ADD COLUMN IF NOT EXISTS|CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS)/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("leaves every existing check with no customer and no reward, and every venue on its own", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "customerId" UUID;');
        expect(sql).toContain(`ADD COLUMN IF NOT EXISTS "rewardKind" TEXT NOT NULL DEFAULT '';`);
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "rewardUnits" INTEGER NOT NULL DEFAULT 0;');
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "loyaltyGroupId" UUID;');
        expect(schema).toMatch(/customerId\s+String\?\s+@db\.Uuid/);
        expect(schema).toMatch(/loyaltyGroupId\s+String\?\s+@db\.Uuid/);
    });

    it("starts a program off and a customer without marketing consent", () => {
        expect(sql).toContain(`"kind" TEXT NOT NULL DEFAULT 'off'`);
        expect(sql).toContain('"marketingConsent" BOOLEAN NOT NULL DEFAULT false');
        expect(schema).toMatch(/kind\s+String\s+@default\("off"\)/);
        expect(schema).toMatch(/marketingConsent\s+Boolean\s+@default\(false\)/);
    });

    it("declares in the schema the three tables it makes, and makes each ledger move once", () => {
        for (const table of ["HospitalityCustomer", "HospitalityLoyaltyProgram", "HospitalityLoyaltyEntry"]) {
            expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
            expect(schema).toContain(`model ${table} {`);
        }
        expect(sql).toContain('"HospitalityLoyaltyEntry_key_key"');
        expect(sql).toContain('"HospitalityCustomer_code_key"');
        expect(sql).toContain('"HospitalityCustomer_cardToken_key"');
    });
});
