/**
 * The cash drawer, void approval, ticket templates and per-method count
 * migration only adds: nullable JSON columns and the void approval switch.
 * Voiding a sent item always asked a manager's PIN before, so every venue
 * that already exists keeps it on (the column arrives with DEFAULT true);
 * only venues created afterwards start with it off (the default then
 * becomes false, as the schema declares). Each statement is safe to run
 * twice: a second ADD is skipped and leaves the stored values alone.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290208000100_hospitality_cash_printing/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("hospitality cash and printing migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(5);
        for (const statement of statements) {
            expect(statement).toMatch(/^ALTER TABLE "Hospitality(Venue|Shift)" (ADD COLUMN IF NOT EXISTS|ALTER COLUMN "voidApproval" SET DEFAULT false$)/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("keeps void approval on for existing venues and off for new ones", () => {
        const add = statements.indexOf('ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "voidApproval" BOOLEAN NOT NULL DEFAULT true');
        const flip = statements.indexOf('ALTER TABLE "HospitalityVenue" ALTER COLUMN "voidApproval" SET DEFAULT false');
        expect(add).toBeGreaterThanOrEqual(0);
        expect(flip).toBeGreaterThan(add);
        expect(schema).toMatch(/voidApproval\s+Boolean\s+@default\(false\)/);
    });

    it("leaves every other column empty, as the schema says", () => {
        expect(schema).toMatch(/cashDrawer\s+Json\?/);
        expect(schema).toMatch(/ticketTemplates\s+Json\?/);
        expect(schema).toMatch(/counts\s+Json\?/);
    });
});
