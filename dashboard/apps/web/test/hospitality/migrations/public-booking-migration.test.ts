/**
 * The public booking migration only adds: the venue's switch (off, so no
 * install opens bookings to the public on its update), its link with the index
 * that keeps it unique, the largest party it takes, and where each reservation
 * came from (every existing one was taken at the stand). Each statement is
 * guarded so a second run is a no-op, and the schema declares what it makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290204000100_hospitality_public_booking/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality public booking migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(5);
        for (const statement of statements) {
            expect(statement).toMatch(/^(ALTER TABLE "Hospitality(Venue|Reservation)" ADD COLUMN IF NOT EXISTS|CREATE UNIQUE INDEX IF NOT EXISTS)/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("leaves every venue's booking page off and every existing booking as taken by staff", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "bookingEnabled" BOOLEAN NOT NULL DEFAULT false;');
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "bookingMaxParty" INTEGER NOT NULL DEFAULT 8;');
        expect(sql).toContain(`"HospitalityReservation" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'staff';`);
        expect(schema).toMatch(/bookingEnabled\s+Boolean\s+@default\(false\)/);
        expect(schema).toMatch(/bookingMaxParty\s+Int\s+@default\(8\)/);
        expect(schema).toMatch(/source\s+String\s+@default\("staff"\)/);
    });

    it("keeps a venue's booking link unique, as the schema declares", () => {
        expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityVenue_bookingSlug_key" ON "HospitalityVenue"("bookingSlug");');
        expect(schema).toMatch(/bookingSlug\s+String\?\s+@unique/);
    });
});
