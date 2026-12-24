/**
 * The station-split migration (fire by prep time) only adds: four columns, each
 * guarded so a second run is a no-op, with a default that keeps what every
 * venue does today - no product timed, no venue or station firing by prep
 * time, no line held back. The schema declares what the SQL makes, and the
 * only path that makes a venue without a pass is the one that creates one.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
    join(
        process.cwd(),
        "../../packages/db/prisma/migrations/20290322000000_hospitality_station_split/migration.sql"
    ),
    "utf8"
);
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const catalog = readFileSync(join(process.cwd(), "../hospitality/src/lib/catalog.ts"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality station split migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(4);
        for (const statement of statements) {
            expect(statement).toMatch(/^ALTER TABLE "Hospitality\w+" ADD COLUMN IF NOT EXISTS/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("keeps every existing row as it was: nullable or defaulting to off", () => {
        expect(sql).toContain(
            '"HospitalityProduct" ADD COLUMN IF NOT EXISTS "prepMinutes" INTEGER;'
        );
        expect(sql).toContain(
            '"HospitalityVenue" ADD COLUMN IF NOT EXISTS "fireByPrep" BOOLEAN NOT NULL DEFAULT false;'
        );
        expect(sql).toContain(
            `"HospitalityStation" ADD COLUMN IF NOT EXISTS "fireByPrep" TEXT NOT NULL DEFAULT '';`
        );
        expect(sql).toContain(
            '"HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "releaseAt" TIMESTAMP(3);'
        );
    });

    it("declares in the schema the columns it makes", () => {
        expect(schema).toMatch(/prepMinutes\s+Int\?/);
        expect(schema).toMatch(/fireByPrep\s+Boolean\s+@default\(false\)/);
        expect(schema).toMatch(/fireByPrep\s+String\s+@default\(""\)/);
        expect(schema).toMatch(/releaseAt\s+DateTime\?/);
    });

    it("leaves the pass on for every venue that exists: the column default is untouched", () => {
        expect(schema).toMatch(/passStep\s+Boolean @default\(true\)/);
        expect(sql).not.toContain("passStep");
    });

    it("turns the pass off only where a venue is created", () => {
        expect(catalog).toContain("...NEW_VENUE_STEPS");
        expect(catalog.match(/NEW_VENUE_STEPS/g)).toHaveLength(2);
    });
});
