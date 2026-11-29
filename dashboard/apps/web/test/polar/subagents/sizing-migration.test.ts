/**
 * The sizing migration ships to installs that may run it twice (an update
 * retried halfway) and that hold years of rows, so it may only add nullable
 * columns, each only when missing, and the schema has to name the same ones.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
    join(process.cwd(), "../../packages/db/prisma/migrations/20290120000000_polar_workflow_size/migration.sql"),
    "utf8"
);
const schema = readFileSync(join(process.cwd(), "../../packages/db/prisma/schema.prisma"), "utf8");

const statements = sql
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("--"));

const COLUMNS: [table: string, column: string, type: string, prisma: RegExp][] = [
    ["PolarPreference", "workflowSize", "TEXT", /workflowSize\s+String\?/],
    ["PolarPreference", "maxConcurrentAgents", "INTEGER", /maxConcurrentAgents\s+Int\?/],
    ["PolarSubagentRun", "heartbeatAt", "TIMESTAMP(3)", /heartbeatAt\s+DateTime\?/],
    ["PolarSubagentRun", "stopRequestedAt", "TIMESTAMP(3)", /stopRequestedAt\s+DateTime\?/]
];

function modelBody(name: string): string {
    const start = schema.indexOf(`model ${name} {`);
    expect(start, name).toBeGreaterThanOrEqual(0);
    return schema.slice(start, schema.indexOf("\n}", start));
}

describe("the Polar sizing migration", () => {
    it("is only nullable columns added when missing, so a second run changes nothing", () => {
        expect(statements).toHaveLength(COLUMNS.length);
        for (const statement of statements)
            expect(statement).toMatch(/^ALTER TABLE "\w+" ADD COLUMN IF NOT EXISTS "\w+" [A-Z0-9()]+;$/);
        expect(statements.join("\n")).not.toMatch(/\bDROP\b|\bDELETE\b|\bTRUNCATE\b|\bUPDATE\b|NOT NULL|\bDEFAULT\b/i);
    });

    it("adds exactly the columns the schema names, with the same types", () => {
        for (const [table, column, type, prisma] of COLUMNS) {
            expect(sql).toContain(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "${column}" ${type};`);
            expect(modelBody(table)).toMatch(prisma);
        }
    });
});
