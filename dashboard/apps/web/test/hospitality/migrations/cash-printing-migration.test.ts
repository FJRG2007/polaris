/**
 * The cash drawer, void approval, ticket templates and per-method count
 * migration only adds: nullable JSON columns, and the void approval switch
 * off (the owner's default: the reason is enough unless a venue turns it on).
 * Each statement is guarded so a second run is a no-op, and the schema
 * declares what it makes.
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
        expect(statements).toHaveLength(4);
        for (const statement of statements) {
            expect(statement).toMatch(/^ALTER TABLE "Hospitality(Venue|Shift)" ADD COLUMN IF NOT EXISTS/);
            expect(statement).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME)\b/i);
        }
    });

    it("leaves void approval off and every other column empty, as the schema says", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "voidApproval" BOOLEAN NOT NULL DEFAULT false;');
        expect(schema).toMatch(/voidApproval\s+Boolean\s+@default\(false\)/);
        expect(schema).toMatch(/cashDrawer\s+Json\?/);
        expect(schema).toMatch(/ticketTemplates\s+Json\?/);
        expect(schema).toMatch(/counts\s+Json\?/);
    });
});
