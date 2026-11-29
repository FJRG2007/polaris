/**
 * The pricing migration only adds, with defaults that price every existing
 * check as before, and every statement can run twice.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290117000000_hospitality_pricing/migration.sql"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("the hospitality pricing migration", () => {
    it("removes and rewrites nothing", () => {
        for (const s of statements) expect(s).not.toMatch(/\bDELETE\b|\bTRUNCATE\b|\bDROP\b|\bUPDATE\b/i);
    });

    it("can run twice", () => {
        for (const s of statements) expect(s).toMatch(/IF NOT EXISTS/);
    });

    it("defaults to no offer, no surcharge, no service charge and the best single offer", () => {
        expect(sql).toContain('"promoOff" INTEGER NOT NULL DEFAULT 0');
        expect(sql).toContain('"surcharge" INTEGER NOT NULL DEFAULT 0');
        expect(sql).toContain('"serviceBp" INTEGER NOT NULL DEFAULT 0');
        expect(sql).toContain("\"promoStacking\" TEXT NOT NULL DEFAULT 'best'");
        expect(sql).toContain("\"surchargeKind\" TEXT NOT NULL DEFAULT 'none'");
    });
});
