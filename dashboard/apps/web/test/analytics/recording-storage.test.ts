/**
 * The two migrations behind heatmaps and replay, and the write that fills the
 * heatmap tables: every statement can be run twice, the schema and the SQL name the
 * same tables, and a beat is stored as counts that add to what is there.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ raw: vi.fn() }));
vi.mock("@polaris/db", () => ({
    prisma: { $executeRaw: db.raw, $transaction: (operations: unknown[]) => Promise.all(operations) },
    Prisma: {
        sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ text: strings.join("?"), values }),
        join: (parts: unknown[]) => ({ text: "joined", values: parts })
    }
}));

import * as heatmap from "@/lib/analytics-heatmap";

const DB = join(process.cwd(), "..", "..", "packages", "db", "prisma");
const read = (name: string) => readFileSync(join(DB, "migrations", name, "migration.sql"), "utf8");
const schema = readFileSync(join(DB, "schema.prisma"), "utf8");

const HEATMAPS = "20290329000000_analytics_heatmaps";
const REPLAYS = "20290330000000_analytics_replays";
const TABLES: Record<string, string[]> = {
    [HEATMAPS]: ["AnalyticsHeatmapCell", "AnalyticsHeatmapTarget", "AnalyticsHeatmapPage"],
    [REPLAYS]: ["AnalyticsReplay", "AnalyticsReplayChunk"]
};

describe.each(Object.entries(TABLES))("%s", (name, tables) => {
    const sql = read(name);

    it("can be run twice: every statement is conditional", () => {
        expect(sql).not.toMatch(/CREATE TABLE\s+(?!IF NOT EXISTS)"/);
        expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX\s+(?!IF NOT EXISTS)/);
        expect(sql).not.toMatch(/ADD COLUMN\s+(?!IF NOT EXISTS)/);
        const adds = sql.match(/ADD CONSTRAINT "([^"]+)"/g) ?? [];
        for (const add of adds) {
            const constraint = /"([^"]+)"/.exec(add)![1]!;
            expect(sql, constraint).toContain(`DROP CONSTRAINT IF EXISTS "${constraint}"`);
        }
        expect(sql).not.toMatch(/\bDROP (TABLE|COLUMN)\b/);
    });

    it.each(tables)("creates %s, which the schema also declares", (table) => {
        expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
        expect(schema).toContain(`model ${table} {`);
    });

    it("is only additive", () => {
        expect(sql).not.toMatch(/^\s*(DELETE|UPDATE|TRUNCATE)\b/im);
    });
});

describe("the schema's indexes follow the filters", () => {
    it("indexes every filter the recordings list offers, with the sort", () => {
        const block = schema.slice(schema.indexOf("model AnalyticsReplay {"), schema.indexOf("model AnalyticsReplayChunk {"));
        for (const column of ["country", "device", "referrerSource", "rageClicks", "customEvents"]) {
            expect(block, column).toContain(`@@index([siteId, ${column}, startedAt])`);
        }
        expect(block).toContain("@@index([siteId, startedAt])");
        expect(block).toContain("@@index([startedAt])");
        expect(read(REPLAYS)).toContain('"AnalyticsReplay_siteId_rageClicks_startedAt_idx"');
    });
});

describe("storing a heatmap beat", () => {
    const site = { id: "0190f2c2-0000-7000-8000-000000000001", rules: { excludedPaths: ["/checkout*"] } };
    const allOn = { heatmaps: true, heatmapPaths: [] as string[], heatmapMoves: false };
    const beat = heatmap.heatmapBeatSchema.parse({
        key: "k",
        url: "/pricing?a=1",
        viewport: "mobile",
        height: 3000,
        clicks: [[10, 20, 2]],
        targets: [["aaaaaaaa", "button", 2]],
        scroll: 6
    });

    it("adds counts per table, and only for a site with heatmaps on", async () => {
        db.raw.mockClear();
        expect(await heatmap.recordHeatmap(site, { ...allOn, heatmaps: false }, beat, Date.now())).toBe(false);
        expect(db.raw).not.toHaveBeenCalled();
        expect(await heatmap.recordHeatmap(site, allOn, beat, Date.now())).toBe(true);
        expect(db.raw).toHaveBeenCalledTimes(3);
        for (const [statement] of db.raw.mock.calls) expect(statement.text).toContain("DO UPDATE SET");
    });

    it("stores nothing for a page the site excludes or leaves off its list", async () => {
        db.raw.mockClear();
        expect(await heatmap.recordHeatmap(site, allOn, { ...beat, url: "/checkout/pay" }, Date.now())).toBe(false);
        expect(await heatmap.recordHeatmap(site, { ...allOn, heatmapPaths: ["/blog/*"] }, beat, Date.now())).toBe(false);
        expect(db.raw).not.toHaveBeenCalled();
    });
});
