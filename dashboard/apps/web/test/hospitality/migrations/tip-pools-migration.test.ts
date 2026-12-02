/**
 * The tip pool migration only adds one nullable column, guarded so a second
 * run is a no-op. Every existing venue reads it as null - not pooled - so an
 * install that updates shares its tips exactly as it did before.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readTipPool, DEFAULT_TIP_POOL } from "@polaris-app/hospitality/src/model/tip-pool";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000600_hospitality_tip_pools/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality tip pools migration", () => {
    it("only adds a nullable column, safe to run twice, with its reverse in the header", () => {
        expect(statements).toEqual(['ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tipPool" JSONB']);
        expect(sql).toContain('DROP COLUMN IF EXISTS "tipPool"');
        expect(schema).toMatch(/tipPool\s+Json\?/);
    });

    it("reads the null every existing venue has as not pooled", () => {
        expect(readTipPool(null)).toEqual(DEFAULT_TIP_POOL);
        expect(DEFAULT_TIP_POOL.mode).toBe("none");
    });
});
