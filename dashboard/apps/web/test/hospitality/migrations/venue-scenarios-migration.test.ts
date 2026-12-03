/**
 * The venue-scenarios migration only adds, can run twice, and leaves every
 * venue doing what it did: each room serves as its venue does and is open all
 * year, a booking holds its table only, every offer runs in the whole venue.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
    join(
        process.cwd(),
        "../../packages/db/prisma/migrations/20290202000100_hospitality_venue_scenarios/migration.sql"
    ),
    "utf8"
);
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
const model = (name: string) =>
    new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`).exec(schema)?.[1] ?? "";

describe("hospitality venue scenarios migration", () => {
    it("only adds, and every statement can run again", () => {
        expect(statements.length).toBeGreaterThan(0);
        for (const s of statements) {
            expect(s).toMatch(
                /^(ALTER TABLE "\w+" ADD COLUMN IF NOT EXISTS|CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS)/
            );
            expect(s).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/);
        }
    });

    it("defaults every existing row to what it does today", () => {
        expect(sql).toContain(
            `ALTER TABLE "HospitalityRoom" ADD COLUMN IF NOT EXISTS "service" TEXT NOT NULL DEFAULT ''`
        );
        expect(sql).toContain(
            `ALTER TABLE "HospitalityRoom" ADD COLUMN IF NOT EXISTS "closed" BOOLEAN NOT NULL DEFAULT false`
        );
        expect(sql).toContain(
            `ALTER TABLE "HospitalityPromotion" ADD COLUMN IF NOT EXISTS "areaIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[]`
        );
        // Nullable: no season and no room booking on any row there is.
        expect(sql).toMatch(/"seasonFrom" TEXT;/);
        expect(sql).toMatch(/"seasonTo" TEXT;/);
        expect(sql).toMatch(/"HospitalityReservation" ADD COLUMN IF NOT EXISTS "roomId" UUID;/);
        // No venue archived, no area a brand, nobody at a second venue.
        expect(sql).toMatch(
            /"HospitalityVenue" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP\(3\);/
        );
        expect(sql).toContain(
            `ALTER TABLE "HospitalityArea" ADD COLUMN IF NOT EXISTS "brand" BOOLEAN NOT NULL DEFAULT false`
        );
        expect(sql).toContain(
            `ALTER TABLE "HospitalityStaff" ADD COLUMN IF NOT EXISTS "alsoVenueIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[]`
        );
    });

    it("matches the schema the client is generated from", () => {
        expect(model("HospitalityRoom")).toMatch(/service\s+String\s+@default\(""\)/);
        expect(model("HospitalityRoom")).toMatch(/closed\s+Boolean\s+@default\(false\)/);
        expect(model("HospitalityRoom")).toMatch(/seasonFrom String\?/);
        expect(model("HospitalityReservation")).toMatch(/roomId\s+String\?\s+@db\.Uuid/);
        expect(model("HospitalityPromotion")).toMatch(
            /areaIds\s+String\[\] @default\(\[\]\) @db\.Uuid/
        );
        expect(model("HospitalityVenue")).toMatch(/archivedAt\s+DateTime\?/);
        expect(model("HospitalityArea")).toMatch(/brand\s+Boolean\s+@default\(false\)/);
        expect(model("HospitalityStaff")).toMatch(
            /alsoVenueIds\s+String\[\]\s+@default\(\[\]\) @db\.Uuid/
        );
        const move = model("HospitalityVenueMove");
        for (const field of ["fromVenueId", "toVenueId", "createdVenue", "plan", "undoneAt"])
            expect(move).toContain(field);
        expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "HospitalityVenueMove"`);
    });
});
