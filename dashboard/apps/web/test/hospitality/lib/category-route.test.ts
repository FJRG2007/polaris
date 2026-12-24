/**
 * Where a category's tickets go when nobody said: a new drinks category starts
 * at the bar and anything else in the kitchen, a station picked is kept as it
 * is, and saving a category that exists without a station (an older screen,
 * the API) keeps the route it has instead of putting it back in the kitchen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const CAT = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({ created: [] as Array<Record<string, unknown>>, updated: [] as Array<Record<string, unknown>> }));

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: "DbNull" },
    prisma: {
        hospitalityCategory: {
            create: async ({ data }: { data: Record<string, unknown> }) => (db.created.push(data), { id: CAT }),
            update: async ({ data }: { data: Record<string, unknown> }) => (db.updated.push(data), { id: CAT })
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({}));

const catalog = await import("@polaris-app/hospitality/src/lib/catalog");
const { categoryInput } = await import("@polaris-app/hospitality/src/model/schemas");

const save = (raw: Record<string, unknown>) => catalog.saveCategory(categoryInput.parse({ color: "slate", ...raw }), "user-1");

beforeEach(() => {
    db.created = [];
    db.updated = [];
});

describe("hospitality category route", () => {
    it("starts a new drinks category at the bar and a new food one in the kitchen", async () => {
        await save({ id: null, name: "Refrescos" });
        await save({ id: null, name: "Carnes" });
        expect(db.created.map((c) => c.station)).toEqual(["bar", "kitchen"]);
    });

    it("keeps the station a person picked, even against the name", async () => {
        await save({ id: null, name: "Cervezas", station: "kitchen" });
        await save({ id: null, name: "Postres", station: "direct" });
        expect(db.created.map((c) => c.station)).toEqual(["kitchen", "direct"]);
    });

    it("leaves the route of a category that exists alone when none is sent", async () => {
        await save({ id: CAT, name: "Refrescos" });
        expect(db.updated[0]).not.toHaveProperty("station");
        await save({ id: CAT, name: "Refrescos", station: "kitchen" });
        expect(db.updated[1]?.station).toBe("kitchen");
    });
});
