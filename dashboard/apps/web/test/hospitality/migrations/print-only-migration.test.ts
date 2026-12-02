/**
 * The preparation-mode migration only adds, and maps every stored venue to
 * exactly what it does today: a venue with preparation on keeps the kitchen
 * screen, one with it off keeps having no kitchen, and every station follows
 * its venue. The switch older readers know (prepStep) is never touched.
 *
 * No PostgreSQL here: the statements are read, not run, and the rows the
 * backfill leaves are read through the same function the server uses.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { prepModeOf, readStationPrepMode, stationPrepMode, stepsOf } from "@polaris-app/hospitality/src/model/stations";

const sql = readFileSync(join(process.cwd(), "../../packages/db/prisma/migrations/20290201000300_hospitality_print_only/migration.sql"), "utf8");
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");
const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

/** What the backfill leaves in a venue row, as the SQL does it. */
function backfilled(row: { prepStep: boolean }): { prepStep: boolean; prepMode: string } {
    return { prepStep: row.prepStep, prepMode: row.prepStep === false ? "none" : "screen" };
}

describe("hospitality print-only migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        expect(statements).toHaveLength(3);
        for (const statement of statements) {
            expect(statement).not.toMatch(/\b(DROP|DELETE|TRUNCATE|RENAME)\b/i);
            if (/^UPDATE/i.test(statement)) expect(statement).toBe(`UPDATE "HospitalityVenue" SET "prepMode" = 'none' WHERE "prepStep" = false AND "prepMode" = 'screen'`);
            else expect(statement).toMatch(/^ALTER TABLE "Hospitality(Venue|Station)" ADD COLUMN IF NOT EXISTS "prepMode" TEXT NOT NULL DEFAULT '(screen)?'$/);
        }
        // The switch stays: nothing rewrites it.
        expect(sql).not.toMatch(/SET "prepStep"/);
    });

    it("declares in the schema the columns and defaults the SQL makes", () => {
        expect(sql).toContain(`ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "prepMode" TEXT NOT NULL DEFAULT 'screen'`);
        expect(sql).toContain(`ALTER TABLE "HospitalityStation" ADD COLUMN IF NOT EXISTS "prepMode" TEXT NOT NULL DEFAULT ''`);
        expect(schema).toMatch(/prepMode\s+String\s+@default\("screen"\)/);
        expect(schema).toMatch(/prepMode\s+String\s+@default\(""\)/);
    });

    it("maps every stored venue to the behavior it has today", () => {
        expect(stepsOf(backfilled({ prepStep: true })).prepMode).toBe("screen");
        expect(stepsOf(backfilled({ prepStep: false })).prepMode).toBe("none");
        // Read before the backfill ran (or on a server that only knows the switch), the answer is the same.
        expect(prepModeOf({ prepStep: true })).toBe("screen");
        expect(prepModeOf({ prepStep: false })).toBe("none");
    });

    it("leaves every existing station following its venue", () => {
        const station = { key: "kitchen", prepMode: readStationPrepMode("") };
        expect(stationPrepMode("kitchen", [station], "screen")).toBe("screen");
        expect(stationPrepMode("kitchen", [station], "none")).toBe("none");
        expect(readStationPrepMode(null)).toBe("");
        expect(readStationPrepMode("bogus")).toBe("");
    });
});
