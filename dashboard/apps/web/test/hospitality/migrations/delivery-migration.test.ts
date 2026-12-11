/**
 * The delivery migration adds and never takes away: columns with defaults
 * that read every existing row as it was (no channel is the table's or the
 * counter's as before, no driver, delivery terms off at 0), one new table,
 * and one backfill that gives delivery to a product whose hours named
 * takeaway - the only way such a product keeps showing for delivery what it
 * showed for takeaway. Each statement is safe to run twice, and the schema
 * declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000800_hospitality_delivery/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality delivery migration", () => {
    it("only adds, guarded so a second run is a no-op", () => {
        for (const statement of statements) {
            expect(statement).toMatch(/^(ALTER TABLE "Hospitality\w+" ADD COLUMN IF NOT EXISTS|CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS|UPDATE "HospitalityProduct")/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("gives every new column a default that leaves existing rows as they were", () => {
        expect(sql).toContain(`ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT '';`);
        expect(sql).toContain(`ALTER TABLE "HospitalityPayment" ADD COLUMN IF NOT EXISTS "driverId" UUID;`);
        for (const column of ["deliveryFee", "deliveryFreeOver", "deliveryMinimum"]) {
            expect(sql).toContain(`ADD COLUMN IF NOT EXISTS "${column}" INTEGER NOT NULL DEFAULT 0;`);
            expect(schema).toMatch(new RegExp(`${column}\\s+Int\\s+@default\\(0\\)`));
        }
        expect(schema).toMatch(/channel\s+String\s+@default\(""\)/);
        expect(schema).toMatch(/driverId\s+String\?\s+@db\.Uuid\n\s+createdAt/);
    });

    it("gives delivery only to products that listed takeaway, and never twice", () => {
        const backfill = statements.find((s) => s.startsWith("UPDATE"))!;
        expect(backfill).toContain(`@> '["takeaway"]'::jsonb`);
        expect(backfill).toContain(`NOT (("schedule"->'channels') @> '["delivery"]'::jsonb)`);
        expect(backfill).toContain(`jsonb_typeof("schedule"->'channels') = 'array'`);
    });

    it("declares in the schema the table it makes, keyed by the order", () => {
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS "HospitalityDelivery"');
        expect(sql).toContain('CONSTRAINT "HospitalityDelivery_pkey" PRIMARY KEY ("orderId")');
        expect(schema).toContain("model HospitalityDelivery {");
        expect(schema).toContain("@@index([venueId, phoneKey])");
    });

    it("carries its reverse in the header", () => {
        expect(sql).toMatch(/-- Reverse:[\s\S]*DROP TABLE IF EXISTS "HospitalityDelivery"/);
    });
});
