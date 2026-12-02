/**
 * The full invoices migration only adds: two venue columns with defaults that
 * keep every venue working as before (series "F", the default request window),
 * one new table, its indexes - one full invoice per check among them - and a
 * trigger that keeps an issued invoice as written. Each statement is guarded so
 * a second run is a no-op; nothing existing is dropped, altered or backfilled.
 * The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000200_hospitality_full_invoices/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const body = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
// A function body holds semicolons of its own: it is set aside while the rest is split.
const blocks: string[] = [];
const statements = body
    .replace(/\$\$[\s\S]*?\$\$/g, (block) => `@@${blocks.push(block) - 1}@@`)
    .split(";")
    .map((s) => s.replace(/@@(\d+)@@/g, (_, i: string) => blocks[Number(i)] ?? "").trim())
    .filter(Boolean);

describe("hospitality full invoices migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        for (const statement of statements) {
            expect(statement).toMatch(
                /^(ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS|CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|DO \$\$|CREATE OR REPLACE FUNCTION|DROP TRIGGER IF EXISTS "HospitalityInvoice_append_only"|CREATE TRIGGER "HospitalityInvoice_append_only")/
            );
            expect(statement).not.toMatch(/\b(DELETE FROM|UPDATE "|TRUNCATE|RENAME|DROP TABLE|DROP COLUMN)\b/i);
        }
    });

    it("gives every venue a working series and the default window without a setting", () => {
        expect(sql).toContain(`ADD COLUMN IF NOT EXISTS "invoicePrefix" TEXT NOT NULL DEFAULT 'F';`);
        expect(sql).toContain(`ADD COLUMN IF NOT EXISTS "invoiceRequestDays" INTEGER;`);
        expect(schema).toMatch(/invoicePrefix\s+String\s+@default\("F"\)/);
        expect(schema).toMatch(/invoiceRequestDays\s+Int\?/);
    });

    it("keeps one full invoice per check and one number per venue", () => {
        expect(sql).toContain(`ON "HospitalityInvoice"("orderId") WHERE "kind" = 'full'`);
        expect(sql).toContain(`"HospitalityInvoice_venueId_number_key" ON "HospitalityInvoice"("venueId", "number")`);
        expect(schema).toContain("model HospitalityInvoice {");
        expect(schema).toContain("@@unique([venueId, number])");
    });

    it("refuses any change to an issued invoice", () => {
        expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON "HospitalityInvoice"/);
    });
});
