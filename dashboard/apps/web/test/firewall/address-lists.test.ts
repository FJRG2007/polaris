/**
 * Saved address lists: what a pasted file becomes, who may use or change one, and that a
 * list a rule points at is not taken away from under it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseListEntries, wafListSchema } from "@/lib/waf-lists-schema";

interface ListRow {
    id: string;
    ownerId: string;
    name: string;
    entries: string;
    updatedAt: Date;
}
let lists: ListRow[] = [];
let scopes: { rules: string; frameRules: string }[] = [];

type Where = { id?: string | { in: string[] }; ownerId?: string };
const found = (where: Where = {}) =>
    lists.filter(
        (row) =>
            (where.ownerId === undefined || row.ownerId === where.ownerId) &&
            (where.id === undefined ||
                (typeof where.id === "string" ? row.id === where.id : where.id.in.includes(row.id)))
    );
const taken = (ownerId: string, name: string, but?: string) => {
    if (lists.some((row) => row.ownerId === ownerId && row.name === name && row.id !== but)) {
        throw Object.assign(new Error("unique"), { code: "P2002" });
    }
};

vi.mock("@polaris/db", () => ({
    prisma: {
        wafIpList: {
            findMany: async ({ where }: { where?: Where }) => found(where),
            findFirst: async ({ where }: { where: Where }) => found(where)[0] ?? null,
            create: async ({ data }: { data: { ownerId: string; name: string; entries: string } }) => {
                taken(data.ownerId, data.name);
                const row = { ...data, id: `list-${lists.length}`, updatedAt: new Date(0) };
                lists.push(row);
                return row;
            },
            updateMany: async ({ where, data }: { where: Where; data: { name: string; entries: string } }) => {
                const rows = found(where);
                for (const row of rows) {
                    taken(row.ownerId, data.name, row.id);
                    Object.assign(row, data);
                }
                return { count: rows.length };
            },
            deleteMany: async ({ where }: { where: Where }) => {
                const gone = found(where);
                lists = lists.filter((row) => !gone.includes(row));
                return { count: gone.length };
            }
        },
        wafRule: { findMany: async () => scopes }
    }
}));

const service = await import("@/lib/waf-lists");
const ana = { id: "ana", operator: false };
const luis = { id: "luis", operator: false };
const boss = { id: "boss", operator: true };
const ruleOn = (id: string) => ({ conditions: [{ field: "ip_list", operator: "equals", values: [id] }] as never });

beforeEach(() => {
    lists = [];
    scopes = [];
});

describe("what a pasted list becomes", () => {
    it("takes lines, commas and notes, once each, and names what is not an address", () => {
        expect(
            parseListEntries("# office\n203.0.113.4, 198.51.100.0/24\r\n203.0.113.4 # again\n2001:DB8::/32\nserver-1\n300.1.1.1")
        ).toEqual({
            entries: ["203.0.113.4", "198.51.100.0/24", "2001:db8::/32"],
            invalid: ["server-1", "300.1.1.1"]
        });
    });

    it("is checked again by the server", () => {
        expect(wafListSchema.safeParse({ name: "a", entries: ["nope"] }).success).toBe(false);
        expect(wafListSchema.safeParse({ name: " ", entries: ["203.0.113.4"] }).success).toBe(false);
        expect(wafListSchema.safeParse({ name: "a", entries: [] }).success).toBe(false);
        expect(wafListSchema.safeParse({ name: "a", entries: ["203.0.113.4"] }).success).toBe(true);
    });
});

describe("a saved list", () => {
    it("belongs to whoever made it, and to whoever runs the instance", async () => {
        const saved = await service.saveWafList(ana, { name: "Office", entries: ["203.0.113.4"] });
        const id = (saved as { id: string }).id;
        expect(await service.wafLists(ana)).toMatchObject([{ id, name: "Office", count: 1, usedBy: 0 }]);
        expect(await service.wafLists(luis)).toEqual([]);
        expect(await service.wafListEntries(luis, id)).toBeNull();
        expect(await service.wafListEntries(boss, id)).toEqual(["203.0.113.4"]);
        expect(await service.saveWafList(luis, { id, name: "Mine", entries: ["10.0.0.1"] })).toEqual({ refused: "gone" });
        expect(await service.deleteWafList(luis, id)).toBe("gone");
        expect(lists[0]!.name).toBe("Office");
    });

    it("does not share a name with another of the same person", async () => {
        await service.saveWafList(ana, { name: "Office", entries: ["203.0.113.4"] });
        expect(await service.saveWafList(ana, { name: "Office", entries: ["10.0.0.1"] })).toEqual({ refused: "name-taken" });
        expect(await service.saveWafList(luis, { name: "Office", entries: ["10.0.0.1"] })).toHaveProperty("id");
    });

    it("stays while a rule points at it", async () => {
        const { id } = (await service.saveWafList(ana, { name: "Office", entries: ["203.0.113.4"] })) as { id: string };
        scopes = [{ rules: JSON.stringify([ruleOn(id)]), frameRules: "[]" }];
        expect(await service.wafLists(ana)).toMatchObject([{ usedBy: 1 }]);
        expect(await service.deleteWafList(ana, id)).toBe("used");
        scopes = [];
        expect(await service.deleteWafList(ana, id)).toBe("deleted");
        expect(lists).toEqual([]);
    });
});

describe("pointing a rule at a list", () => {
    it("takes the reader's own lists and keeps what the rule already had", async () => {
        const { id } = (await service.saveWafList(ana, { name: "Office", entries: ["203.0.113.4"] })) as { id: string };
        const sent = service.listsNamed([{ conditions: [{ match: "any", conditions: ruleOn(id).conditions }] as never }]);
        expect([...sent]).toEqual([id]);
        expect(await service.listsWithinReach(ana, sent, new Set())).toBe(true);
        expect(await service.listsWithinReach(luis, sent, new Set())).toBe(false);
        expect(await service.listsWithinReach(luis, sent, sent)).toBe(true);
        expect(await service.listsWithinReach(ana, new Set(["made-up"]), new Set())).toBe(false);
    });

    it("answers for the counts on the screen", async () => {
        const { id } = (await service.saveWafList(ana, { name: "Office", entries: ["203.0.113.0/24"] })) as { id: string };
        const compiled = await service.compiledLists(new Set([id]));
        expect(compiled.get(id)?.has("203.0.113.77")).toBe(true);
        expect(compiled.get(id)?.has("198.51.100.1")).toBe(false);
    });
});
