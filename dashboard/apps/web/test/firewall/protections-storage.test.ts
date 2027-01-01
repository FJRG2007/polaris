/**
 * Where a scope's protections are kept: beside its rules, saved by a page of their own, so
 * neither page undoes the other. And the packs that arrive later, switched on once.
 */

import { NO_WAF_PROTECTIONS } from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
let rows: Row[] = [];
const settings = new Map<string, string>();

const found = (where: Row) => {
    const key = (where.scopeType_scopeId ?? where) as Row;
    return rows.filter((row) =>
        Object.entries(key).every(([name, value]) => {
            const listed = (value as { in?: unknown[] } | null)?.in;
            return listed ? listed.includes(row[name]) : row[name] === value;
        })
    );
};

vi.mock("@polaris/db", () => ({
    prisma: {
        wafRule: {
            findUnique: async ({ where }: { where: Row }) => found(where)[0] ?? null,
            findMany: async ({ where }: { where: Row }) => found(where),
            count: async ({ where }: { where: Row }) => found(where).length,
            deleteMany: async ({ where }: { where: Row }) => {
                rows = rows.filter((row) => !found(where).includes(row));
            },
            update: async ({ where, data }: { where: Row; data: Row }) =>
                Object.assign(found(where)[0]!, data),
            updateMany: async ({ where, data }: { where: Row; data: Row }) =>
                found(where).forEach((row) => Object.assign(row, data)),
            upsert: async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
                const row = found(where)[0];
                if (row) Object.assign(row, update);
                else rows.push({ id: `row-${rows.length}`, protections: "{}", ...create });
            }
        }
    }
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@/lib/restore-points", async (original) => ({
    ...(await original<object>()),
    capture: async () => undefined
}));

const waf = await import("@/lib/waf-service");
const { protections: _, ...EMPTY } = await waf.getWafRule("u", "global", "");

beforeEach(() => {
    rows = [];
    settings.clear();
});

describe("a scope's protections", () => {
    const wanted = { ...NO_WAF_PROTECTIONS, botFight: true };

    it("are kept when its rules are saved", async () => {
        await waf.setWafProtections("u", "global", "", wanted);
        await waf.setWafRule("u", "global", "", { ...EMPTY, requireLogin: true });
        const read = await waf.getWafRule("u", "global", "");
        expect(read.protections).toEqual(wanted);
        expect(read.requireLogin).toBe(true);
    });

    it("leave its rules as they were", async () => {
        await waf.setWafRule("u", "global", "", { ...EMPTY, requireLogin: true, presets: ["cms-probes"] });
        await waf.setWafProtections("u", "global", "", wanted);
        const read = await waf.getWafRule("u", "global", "");
        expect(read.requireLogin).toBe(true);
        expect(read.presets).toEqual(["cms-probes"]);
        await waf.setWafProtections("u", "global", "", NO_WAF_PROTECTIONS);
        expect(await waf.getWafRule("u", "global", "")).toEqual({
            ...read,
            protections: NO_WAF_PROTECTIONS
        });
    });

    it("do not take a scope nobody had written out of the rules it was enforcing", async () => {
        const before = await waf.getWafRule("u", "global", "");
        expect(before.presets).toContain("scanners");
        await waf.setWafProtections("u", "global", "", wanted);
        expect((await waf.getWafRule("u", "global", "")).presets).toEqual(before.presets);
    });
});

describe("a pack that arrives later", () => {
    it("is switched on once where a list was already saved, and stays off after that", async () => {
        rows = [
            { id: "g", scopeType: "global", scopeId: "", presets: '["scanners"]' },
            { id: "a", scopeType: "application", scopeId: "x", presets: "[]" }
        ];
        expect(await waf.armLaterPacks()).toBe(true);
        expect(rows.map((row) => row.presets)).toEqual(['["scanners","known-exploits"]', "[]"]);
        rows[0]!.presets = '["scanners"]';
        expect(await waf.armLaterPacks()).toBe(false);
        expect(rows[0]!.presets).toBe('["scanners"]');
    });
});
