/**
 * The stock migration only adds: two columns with defaults, the stock tables
 * and their indexes, each guarded so a second run is a no-op. Its one data
 * statement marks the lines already sent (or on closed checks) as taken, and
 * only where nothing marked them, so an install that updates never takes
 * stock for a sale made before stock existed, and a second run changes
 * nothing. The ledger refuses edits and deletes. The schema declares what the
 * SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000700_hospitality_stock/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const body = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");

const TABLES = [
    "HospitalityStockItem",
    "HospitalityStockLevel",
    "HospitalityStockMovement",
    "HospitalityRecipe",
    "HospitalityStockHold",
    "HospitalitySupplier",
    "HospitalityPurchaseOrder",
    "HospitalityPurchaseLine",
    "HospitalityStockCount",
    "HospitalityStockCountLine"
];

describe("hospitality stock migration", () => {
    it("adds columns with defaults or nullable, and makes every table and index only if missing", () => {
        expect(body).toContain('ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "stockAt" TIMESTAMP(3);');
        expect(body).toContain('ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "stockAutoSoldOut" BOOLEAN NOT NULL DEFAULT false;');
        for (const table of TABLES) {
            expect(body).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
            expect(schema).toContain(`model ${table} {`);
        }
        expect(body).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
        expect(body).not.toMatch(/\b(DROP TABLE|DROP COLUMN|DELETE FROM|TRUNCATE|RENAME)\b/i);
        expect(schema).toMatch(/stockAt\s+DateTime\?/);
        expect(schema).toMatch(/stockAutoSoldOut\s+Boolean\s+@default\(false\)/);
    });

    it("marks only lines nobody marked, so a second run changes nothing", () => {
        const updates = body.match(/^UPDATE[\s\S]*?;/gm) ?? [];
        expect(updates).toHaveLength(1);
        expect(updates[0]).toContain('"stockAt" IS NULL');
        expect(updates[0]).toContain("<> 'pending'");
    });

    it("keeps the ledger append-only", () => {
        expect(body).toContain('CREATE TRIGGER "HospitalityStockMovement_append_only" BEFORE UPDATE OR DELETE ON "HospitalityStockMovement"');
        expect(body.indexOf('DROP TRIGGER IF EXISTS "HospitalityStockMovement_append_only"')).toBeLessThan(body.indexOf("CREATE TRIGGER"));
    });

    it("says how to undo it", () => {
        for (const table of TABLES) expect(sql).toContain(`--   DROP TABLE IF EXISTS "${table}";`);
    });
});
