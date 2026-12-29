/**
 * The catalog owner migration only adds: one nullable column and its index per
 * table, then a backfill in one block that a second run skips. It drops and
 * renames nothing, deletes nothing, and changes in history (closed checks, the
 * stock ledger) only the id of the row named. The schema declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290423000000_hospitality_catalog_owner/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8").replace(/\r\n/g, "\n");
const body = sql.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("--")).join("\n");

const TABLES = ["Category", "ModifierSet", "Product", "StockItem", "Supplier", "CatalogChange"].map((name) => `Hospitality${name}`);

describe("hospitality printer owner migration", () => {
    const printers = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290423000100_hospitality_printer_owner/migration.sql"), "utf8");

    it("only adds: a nullable owner and its index, and drops or deletes nothing", () => {
        expect(printers).toContain('ALTER TABLE "ReceiptPrinter" ADD COLUMN IF NOT EXISTS "orgId" UUID;');
        expect(printers).toContain('CREATE INDEX IF NOT EXISTS "ReceiptPrinter_orgId_idx" ON "ReceiptPrinter"("orgId");');
        expect(printers).not.toMatch(/DROP (TABLE|COLUMN|INDEX)|RENAME|DELETE FROM|TRUNCATE/);
        expect(schema.slice(schema.indexOf("\nmodel ReceiptPrinter {")).split("\n}")[0]).toMatch(/\n\s+orgId\s+String\?\s+@db\.Uuid/);
    });
});

describe("hospitality catalog owner migration", () => {
    it.each(TABLES)("adds a nullable owner and its index to %s, as the schema declares", (table) => {
        expect(body).toContain(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "orgId" UUID;`);
        expect(body).toContain(`CREATE INDEX IF NOT EXISTS "${table}_orgId_idx" ON "${table}"("orgId");`);
        const model = schema.slice(schema.indexOf(`\nmodel ${table} {`)).split("\n}")[0]!;
        expect(model).toMatch(/\n\s+orgId\s+String\?\s+@db\.Uuid/);
        expect(model).toContain("@@index([orgId])");
    });

    it("drops, renames and deletes nothing, and rewrites only the ids history names", () => {
        expect(body).not.toMatch(/DROP (TABLE|COLUMN|INDEX)|RENAME|DELETE FROM|TRUNCATE/);
        expect(body.match(/UPDATE "HospitalityStockMovement" x SET "\w+" = [\w.]+/g)).toEqual(['UPDATE "HospitalityStockMovement" x SET "itemId" = k.new']);
        expect(body.match(/UPDATE "HospitalityOrderLine" x SET "\w+" = [\w.]+/g)).toEqual(['UPDATE "HospitalityOrderLine" x SET "productId" = k.new']);
    });

    it("backfills in one block that a second run leaves alone", () => {
        expect(body.match(/DO \$\$/g)).toHaveLength(1);
        expect(body).toContain('OR EXISTS (SELECT 1 FROM "HospitalityProduct" WHERE "orgId" IS NOT NULL)');
        expect(body.match(/DISABLE TRIGGER/g)).toHaveLength(body.match(/ENABLE TRIGGER/g)!.length);
    });
});
