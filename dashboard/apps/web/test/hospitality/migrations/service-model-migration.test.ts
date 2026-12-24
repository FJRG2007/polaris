/**
 * The service model migration only adds, and gives every existing venue the
 * stations it already routes to - so after an update each line of a realistic
 * menu (drinks to the bar, food to the kitchen, pizzas to a station typed in
 * an import) goes exactly where it went before, from every room.
 *
 * No PostgreSQL here: the statements are read, not run. The rows the backfill
 * makes are the ones `startingStations` makes for a venue that had none, and
 * those are routed below.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    resolveStation,
    startingStations,
    stepsOf,
    type Station
} from "@polaris-app/hospitality/src/model/stations";

const sql = readFileSync(
    join(
        process.cwd(),
        "../../packages/db/prisma/migrations/20290201000200_hospitality_service_model/migration.sql"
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

describe("hospitality service model migration", () => {
    it("only adds, and every statement is safe to run twice", () => {
        for (const statement of statements) {
            expect(statement).not.toMatch(/\b(DROP|DELETE|TRUNCATE|RENAME)\b/i);
            if (/^INSERT/i.test(statement))
                expect(statement).toMatch(/ON CONFLICT \("venueId", "key"\) DO NOTHING$/);
            else if (/^UPDATE/i.test(statement))
                expect(statement).toBe(
                    `UPDATE "HospitalityStation" SET "key" = "id"::text WHERE "key" = ''`
                );
            else
                expect(statement).toMatch(
                    /^(ALTER TABLE "Hospitality(Venue|Station)" ADD COLUMN IF NOT EXISTS|CREATE UNIQUE INDEX IF NOT EXISTS)/
                );
        }
    });

    it("adds the steps switched on, so every venue keeps its kitchen, bar and pass", () => {
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "prepStep" BOOLEAN NOT NULL DEFAULT true');
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "passStep" BOOLEAN NOT NULL DEFAULT true');
        expect(schema).toMatch(/prepStep\s+Boolean @default\(true\)/);
        expect(schema).toMatch(/passStep\s+Boolean @default\(true\)/);
        // An existing venue's cleaning step is its freeAfterPaying, unchanged.
        expect(stepsOf({ prepStep: true, passStep: true, freeAfterPaying: false })).toEqual({
            prep: true,
            prepMode: "screen",
            pass: true,
            cleaning: true,
            fireByPrep: false
        });
    });

    it("declares in the schema the key, the rooms and the unique key the SQL makes", () => {
        expect(sql).toContain(
            '"HospitalityStation_venueId_key_key" ON "HospitalityStation"("venueId", "key")'
        );
        expect(schema).toContain("@@unique([venueId, key])");
        expect(schema).toMatch(/roomIds\s+String\[\] @default\(\[\]\) @db\.Uuid/);
    });

    it("backfills the kitchen, the bar and every other route name except the direct one", () => {
        expect(sql).toMatch(/'kitchen', '', 'kitchen', 0 FROM "HospitalityVenue"/);
        expect(sql).toMatch(/'bar', '', 'bar', 1 FROM "HospitalityVenue"/);
        expect(sql).toContain(`WHERE r."station" NOT IN ('', 'kitchen', 'bar', 'direct')`);
    });

    it("routes a realistic existing menu exactly as before, from every room and from the bar", () => {
        // Categories and product overrides as a bar's menu has them today.
        const routes = ["kitchen", "bar", "bar", "kitchen", "pizza", null];
        const before = (route: string) => route;
        let i = 0;
        const backfilled: Station[] = startingStations(routes).map((s) => ({
            ...s,
            id: `s${i++}`,
            roomIds: []
        }));
        for (const route of ["kitchen", "bar", "pizza"]) {
            for (const room of [
                "0196f1d2-0000-7000-8000-00000000a001",
                "0196f1d2-0000-7000-8000-00000000a002",
                null
            ]) {
                expect(resolveStation(backfilled, route, room)).toBe(before(route));
            }
        }
    });
});
