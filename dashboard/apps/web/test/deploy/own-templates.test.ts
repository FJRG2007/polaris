/** Who reaches a saved template, who may change it, and that its file is never kept readable. */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    ownerId: string;
    orgId: string | null;
    name: string;
    description: string;
    source: Uint8Array;
    createdById: string | null;
}
let rows: Row[] = [];
type Where = Partial<Omit<Row, "name">> & { name?: { equals: string } };
const matches = (where: Where) => (row: Row) =>
    Object.entries(where).every(([key, value]) =>
        key === "name"
            ? row.name.toLowerCase() === (value as { equals: string }).equals.toLowerCase()
            : row[key as keyof Row] === value
    );
vi.mock("@polaris/db", () => ({
    prisma: {
        deployTemplate: {
            findMany: async ({ where }: { where: Where }) => rows.filter(matches(where)),
            findFirst: async ({ where }: { where: Where }) => rows.find(matches(where)) ?? null,
            count: async ({ where }: { where: Where }) => rows.filter(matches(where)).length,
            create: async ({ data }: { data: Omit<Row, "id"> }) => {
                const row = { ...data, id: `t${rows.length + 1}` };
                rows.push(row);
                return row;
            },
            update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
                Object.assign(rows.find((row) => row.id === where.id)!, data),
            deleteMany: async ({ where }: { where: { id: string } }) => {
                rows = rows.filter((row) => row.id !== where.id);
            }
        }
    }
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") })
}));

const own = await import("@/lib/deploy/own-templates");
const mine = { ownerId: "ana", orgId: null, isOwner: true };
const org = { ownerId: "ana", orgId: "org", isOwner: false };
const text = (body: string) => ({ kind: "text" as const, text: body });
const save = (shelf: typeof mine | typeof org, who: string, name: string, body = "services: {}") =>
    own.saveOwnTemplate(shelf, who, { name, description: "", source: text(body) });

beforeEach(() => {
    rows = [];
});

describe("saved templates", () => {
    it("gives back what was saved and keeps it sealed", async () => {
        const { id } = await save(mine, "ana", "Shop", "services: # hunter2");
        expect(Buffer.from(rows[0]!.source).toString("latin1")).not.toContain("hunter2");
        expect(await own.ownTemplateSource(mine, id)).toEqual(text("services: # hunter2"));
    });

    it("keeps each shelf to itself", async () => {
        const { id } = await save(org, "bea", "Shop");
        expect(await own.listOwnTemplates(mine, "ana")).toEqual([]);
        await expect(own.ownTemplateSource(mine, id)).rejects.toMatchObject({ reason: "missing" });
        await expect(own.deleteOwnTemplate(mine, "ana", id)).rejects.toMatchObject({
            reason: "missing"
        });
        expect(await own.listOwnTemplates(org, "cai")).toMatchObject([{ name: "Shop", mine: false }]);
    });

    it("replaces under the same name only for who saved it", async () => {
        const first = await save(org, "bea", "Shop");
        expect(await save(org, "bea", "shop", "services: {a: 1}")).toEqual({
            id: first.id,
            replaced: true
        });
        await expect(save(org, "cai", "Shop")).rejects.toMatchObject({ reason: "taken" });
        await expect(own.deleteOwnTemplate(org, "cai", first.id)).rejects.toMatchObject({
            reason: "notYours"
        });
        await own.deleteOwnTemplate(org, "bea", first.id);
        expect(rows).toEqual([]);
    });

    it("stops at a number a list can hold", async () => {
        for (let at = 0; at < own.OWN_TEMPLATES_MOST; at += 1) await save(mine, "ana", `t ${at}`);
        await expect(save(mine, "ana", "one more")).rejects.toMatchObject({ reason: "tooMany" });
        expect((await save(mine, "ana", "t 3")).replaced).toBe(true);
    });
});
