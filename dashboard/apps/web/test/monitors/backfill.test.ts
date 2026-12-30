/**
 * The migration that makes monitors their own thing: nothing is dropped, and
 * every check that existed stays on its service. There is no database here, so
 * this holds the SQL itself to that.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
    resolve(
        import.meta.dirname,
        "../../../../packages/db/prisma/migrations/20290424000000_uptime_monitors/migration.sql"
    ),
    "utf8"
).replace(/--.*$/gm, "");

describe("the monitors migration", () => {
    it("removes no table, column or row", () => {
        expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)|DELETE\s+FROM|TRUNCATE|RENAME/i);
    });

    it("links every check to the service it was on", () => {
        expect(sql).toMatch(
            /INSERT INTO "StatusMonitorLink" \("componentId", "checkId", "createdAt"\)\s+SELECT "componentId", "id", "createdAt" FROM "StatusCheck" WHERE "componentId" IS NOT NULL/
        );
    });

    it("lets a monitor outlive the service it was on", () => {
        expect(sql).toContain('DROP CONSTRAINT IF EXISTS "StatusCheck_componentId_fkey"');
        expect(sql).toContain('ALTER COLUMN "componentId" DROP NOT NULL');
    });

    it("names each one after its service and keeps an outage that is open", () => {
        expect(sql).toMatch(/UPDATE "StatusCheck" AS c SET "name" = s\."name"/);
        expect(sql).toMatch(/INSERT INTO "MonitorOutage"[\s\S]*"alertedDownAt" IS NOT NULL/);
    });
});
