/**
 * Gift cards arrived with three new tables and one nullable column on the
 * order. The migration must be additive and safe to run twice (every install
 * is updated from the Settings button, never by hand), match the Prisma
 * schema column for column, and carry the database's own guards: a balance
 * never below zero, uses never past the limit, and moves that cannot be
 * edited or deleted.
 *
 * No PostgreSQL here: the statements are read, not run.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290202000100_hospitality_gift_cards/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const code = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");

function modelFields(name: string): string[] {
    const body = new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`).exec(schema)?.[1] ?? "";
    return body
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^[a-z]\w*\s+[A-Z]/.test(l) && !/\s(Hospitality\w+)(\[\])?(\s|$)/.test(l))
        .map((l) => l.split(/\s+/)[0]!);
}

function tableColumns(name: string): string[] {
    const body = new RegExp(`CREATE TABLE IF NOT EXISTS "${name}" \\(([\\s\\S]*?)\\n\\);`).exec(code)?.[1] ?? "";
    return [...body.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]!);
}

describe("the gift cards migration", () => {
    it("only adds: nothing dropped, every create guarded so a second run changes nothing", () => {
        expect(code).not.toMatch(/DROP TABLE|DROP COLUMN|ALTER COLUMN|DELETE FROM|TRUNCATE/i);
        for (const statement of code.match(/CREATE (TABLE|UNIQUE INDEX|INDEX) [^(]*/g) ?? []) expect(statement).toContain("IF NOT EXISTS");
        expect(code).toMatch(/ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "voucherId" UUID;/);
        expect(code.match(/ADD CONSTRAINT/g)?.length).toBe(code.match(/EXCEPTION WHEN duplicate_object THEN NULL/g)?.length);
        expect(code).toMatch(/DROP TRIGGER IF EXISTS "HospitalityGiftCardMove_append_only"/);
    });

    it("says how to undo it", () => {
        expect(sql).toMatch(/-- Reverse:/);
        expect(sql).toMatch(/--\s+DROP TABLE IF EXISTS "HospitalityGiftCard";/);
    });

    it("matches the schema, column for column", () => {
        for (const model of ["HospitalityGiftCard", "HospitalityGiftCardMove", "HospitalityGiftCardHold"]) {
            expect(modelFields(model).length).toBeGreaterThan(5);
            expect(tableColumns(model).sort()).toEqual(modelFields(model).sort());
        }
        expect(schema).toMatch(/model HospitalityOrder \{[\s\S]*?\n {4}voucherId +String\? +@db\.Uuid/);
    });

    it("keeps the money right in the database itself", () => {
        expect(code).toMatch(/CHECK \("balance" >= 0\)/);
        expect(code).toMatch(/CHECK \("uses" >= 0 AND \("maxUses" = 0 OR "uses" <= "maxUses"\)\)/);
        expect(code).toMatch(/BEFORE UPDATE OR DELETE ON "HospitalityGiftCardMove"/);
        expect(code).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityGiftCard_codeHash_key"/);
        expect(code).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityGiftCardHold_cardId_orderId_key"/);
    });
});
