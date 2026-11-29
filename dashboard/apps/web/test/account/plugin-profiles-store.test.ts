/**
 * The account's copy of a device plugin's profiles takes a change only from
 * the revision it holds, so one computer never writes over another's change it
 * has not seen; a refusal answers what the account has. A deleted profile
 * keeps its row with no file, so the other computers delete it too.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NO_PLUGIN_PROFILE_RULES, PLUGIN_PROFILE_FILE_FORMAT } from "@polaris/core/device-plugins";

const db = vi.hoisted(() => ({
    rows: [] as { userId: string; plugin: string; profileId: string; revision: number; file: unknown; deletedAt: Date | null }[]
}));

vi.mock("@polaris/db", () => {
    const matches = (row: (typeof db.rows)[number], where: Record<string, unknown>) =>
        Object.entries(where).every(([key, value]) => (key === "deletedAt" ? row.deletedAt !== null && row.deletedAt < (value as { lt: Date }).lt : (row as Record<string, unknown>)[key] === value));
    return {
        Prisma: { DbNull: null },
        prisma: {
            devicePluginProfile: {
                findMany: async ({ where }: { where: Record<string, unknown> }) => db.rows.filter((row) => matches(row, where)),
                findUnique: async ({ where }: { where: { userId_plugin_profileId: Record<string, unknown> } }) => db.rows.find((row) => matches(row, where.userId_plugin_profileId)) ?? null,
                count: async ({ where }: { where: Record<string, unknown> }) => db.rows.filter((row) => matches(row, where)).length,
                deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
                    const before = db.rows.length;
                    db.rows = db.rows.filter((row) => !matches(row, where));
                    return { count: before - db.rows.length };
                },
                create: async ({ data }: { data: (typeof db.rows)[number] }) => {
                    if (db.rows.some((row) => row.userId === data.userId && row.plugin === data.plugin && row.profileId === data.profileId)) throw new Error("unique");
                    db.rows.push({ ...data, deletedAt: null });
                    return data;
                },
                updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<(typeof db.rows)[number]> }) => {
                    const found = db.rows.filter((row) => matches(row, where));
                    for (const row of found) Object.assign(row, data);
                    return { count: found.length };
                }
            }
        }
    };
});

const store = await import("@/lib/device-plugin-profiles");

const PLUGIN = "hercules-stream100";
const file = (knob: string) => ({ format: PLUGIN_PROFILE_FILE_FORMAT, version: 1 as const, plugin: PLUGIN, name: "Work", rules: NO_PLUGIN_PROFILE_RULES, values: { knob1: knob }, actions: [] });

beforeEach(() => {
    db.rows = [];
});

describe("profiles on the account", () => {
    it("creates at revision 1, moves on one revision a change, and refuses a change made from an old one", async () => {
        expect(await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: "work", baseRevision: 0, file: file("calls") })).toEqual({ ok: true, revision: 1 });
        expect(await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: "work", baseRevision: 1, file: file("music") })).toEqual({ ok: true, revision: 2 });
        expect(await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: "work", baseRevision: 1, file: file("games") })).toEqual({ ok: false, current: { id: "work", revision: 2, file: file("music") } });
        // A second computer creating the same profile meets the first one's.
        expect(await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: "work", baseRevision: 0, file: file("games") })).toEqual({ ok: false, current: { id: "work", revision: 2, file: file("music") } });
        expect(await store.listAccountPluginProfiles("u1", PLUGIN)).toEqual([{ id: "work", revision: 2, file: file("music") }]);
        expect(await store.listAccountPluginProfiles("u2", PLUGIN)).toEqual([]);
    });

    it("keeps a deleted profile as a row with no file, and stops taking new ones past the cap", async () => {
        await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: "work", baseRevision: 0, file: file("calls") });
        expect(await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: "work", baseRevision: 1, file: null })).toEqual({ ok: true, revision: 2 });
        expect(await store.listAccountPluginProfiles("u1", PLUGIN)).toEqual([{ id: "work", revision: 2, file: null }]);
        for (let index = 1; index < store.MAX_ACCOUNT_PLUGIN_PROFILE_ROWS; index++) await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: `p${index}`, baseRevision: 0, file: file("calls") });
        expect(await store.writeAccountPluginProfile("u1", { plugin: PLUGIN, id: "one-more", baseRevision: 0, file: file("calls") })).toBe("full");
    });
});
