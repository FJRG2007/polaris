/**
 * The time clock migration only adds: two nullable columns and three tables,
 * each guarded so a second run is a no-op, nothing existing dropped or
 * backfilled. The clockings and corrections are append-only in the database
 * itself for four years (Spain's registro de jornada), and neither is tied to
 * the staff row or the venue, so removing either keeps the record. The schema
 * declares what the SQL makes.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290125000500_hospitality_clock_in/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const body = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
// The trigger function's body holds semicolons of its own: everything outside it is split into statements.
const fn = /CREATE OR REPLACE FUNCTION hospitality_clock_keep\(\)[\s\S]*?\$\$ LANGUAGE plpgsql;/.exec(body)?.[0] ?? "";
const statements = body
    .replace(fn, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

function model(name: string): string {
    return new RegExp(`model ${name} \\{[\\s\\S]*?\\n\\}`).exec(schema)?.[0] ?? "";
}

describe("hospitality clock-in migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        expect(fn).not.toBe("");
        for (const statement of statements) {
            expect(statement).toMatch(/^(ALTER TABLE "Hospitality(Venue|Staff)" ADD COLUMN IF NOT EXISTS|CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|DROP TRIGGER IF EXISTS|CREATE TRIGGER)/);
            if (!statement.startsWith("CREATE TRIGGER")) expect(statement).not.toMatch(/\b(DELETE|UPDATE|TRUNCATE|RENAME)\b/);
            if (/^DROP/.test(statement)) expect(statement).toMatch(/^DROP TRIGGER IF EXISTS/);
        }
    });

    it("keeps the clockings and corrections four years, refusing any change", () => {
        expect(fn).toContain("interval '4 years'");
        expect(fn).toContain("TG_OP = 'DELETE'");
        for (const table of ["HospitalityClockEvent", "HospitalityClockAmendment"]) {
            expect(sql).toContain(`CREATE TRIGGER "${table}_append_only" BEFORE UPDATE OR DELETE ON "${table}"`);
        }
    });

    it("declares in the schema the tables it makes, with no foreign key to the person or the venue", () => {
        for (const table of ["HospitalityClockEvent", "HospitalityClockAmendment", "HospitalityClockTag"]) {
            expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
            expect(model(table)).not.toBe("");
            expect(model(table)).not.toContain("@relation");
        }
        expect(sql).not.toMatch(/FOREIGN KEY/i);
        expect(model("HospitalityClockTag")).toContain("@@unique([venueId, hash])");
    });

    it("adds the weekly hours as nullable, so the default lives in code", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "clockWeeklyMinutes" INTEGER;');
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "weeklyMinutes" INTEGER;');
        expect(model("HospitalityVenue")).toMatch(/clockWeeklyMinutes\s+Int\?/);
        expect(model("HospitalityStaff")).toMatch(/weeklyMinutes\s+Int\?/);
    });
});
